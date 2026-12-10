import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Search, Trash2, UserCog, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type { AuthUser, PaginationMeta, UserItem, UserRole } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';

interface UsersViewProps {
  currentUser: AuthUser;
}

export function UsersView({ currentUser }: UsersViewProps) {
  const [users, setUsers] = useState<UserItem[]>([]);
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
  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('teacher');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<UserItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await apiFetch<{ users: UserItem[]; pagination: PaginationMeta }>(
        `/api/users?${params.toString()}`
      );
      setUsers(res.users);
      setPagination(res.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data user.');
    } finally {
      setLoading(false);
    }
  }, [page, limit, debouncedSearch]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  function openCreate() {
    setEditingUser(null);
    setName('');
    setEmail('');
    setPhone('');
    setRole('teacher');
    setPassword('');
    setError('');
    setModalOpen(true);
  }

  function openEdit(u: UserItem) {
    setEditingUser(u);
    setName(u.name);
    setEmail(u.email.includes('@') ? u.email.slice(0, u.email.indexOf('@')) : u.email);
    setPhone(u.phone || '');
    setRole(u.role);
    setPassword('');
    setError('');
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      if (editingUser) {
        const updated = await apiFetch<UserItem>(`/api/users/${editingUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({ name: name.trim(), email: email.trim(), phone: phone.trim(), role, password }),
        });
        setUsers((prev) => prev.map((u) => (u.id === editingUser.id ? updated : u)));
        setFeedback(`Akun ${name.trim()} berhasil diperbarui.`);
      } else {
        const created = await apiFetch<UserItem>('/api/users', {
          method: 'POST',
          body: JSON.stringify({ name: name.trim(), email: email.trim(), phone: phone.trim(), role, password }),
        });
        setUsers((prev) => [created, ...prev].slice(0, limit));
        setPagination((prev) => ({
          ...prev,
          total: prev.total + 1,
          totalPages: Math.max(1, Math.ceil((prev.total + 1) / prev.limit)),
        }));
        setFeedback(`Akun ${name.trim()} berhasil ditambahkan.`);
      }
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan user.');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/users/${deleteTarget.id}`, { method: 'DELETE' });
      setUsers((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      setPagination((prev) => {
        const nextTotal = Math.max(0, prev.total - 1);
        return {
          ...prev,
          total: nextTotal,
          totalPages: Math.max(1, Math.ceil(nextTotal / prev.limit)),
        };
      });
      setFeedback(`Akun ${deleteTarget.name} telah dihapus.`);
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus user.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Data User</h1>
          <p className="mt-1 text-xs text-slate-500">
            Kelola akun Administrator, Guru Piket, dan Guru / Wali Kelas ({pagination.total} akun terdaftar).
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap shrink-0 w-full sm:w-auto"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>Tambah User</span>
        </button>
      </div>

      <div className="relative max-w-xs">
        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Cari nama, username, atau email..."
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
                <th className="py-3 px-4">Nama Lengkap</th>
                <th className="py-3 px-4">Username</th>
                <th className="py-3 px-4">No. WhatsApp</th>
                <th className="py-3 px-4">Peran</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows rows={5} columns={6} />
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center">
                    <UserCog className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-700">Belum ada user yang sesuai</p>
                  </td>
                </tr>
              ) : (
                users.map((u, idx) => (
                  <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {(pagination.page - 1) * pagination.limit + idx + 1}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900">
                      {u.name}
                      {u.id === currentUser.id && (
                        <span className="ml-2 text-[11px] font-medium text-sky-600">(Anda)</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700">
                      {u.email.includes('@') ? u.email.slice(0, u.email.indexOf('@')) : u.email}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {u.phone || <span className="font-sans text-slate-400">Belum diisi</span>}
                    </td>
                    <td className="py-3 px-4">
                      <div className="space-y-0.5">
                        <div
                          className={`text-xs font-semibold ${
                            u.role === 'admin'
                              ? 'text-violet-700'
                              : u.role === 'piket'
                                ? 'text-sky-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {u.role === 'admin'
                            ? 'Administrator'
                            : u.role === 'piket'
                              ? 'Guru Piket'
                              : 'Guru / Wali Kelas'}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {u.role === 'admin'
                            ? 'Akses penuh & kelola sistem'
                            : u.role === 'piket'
                              ? 'Kiosk, absensi manual & kartu RFID'
                              : 'Lihat data & cetak laporan saja'}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(u)}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-sky-600 inline-flex items-center gap-1 whitespace-nowrap"
                          title="Edit user"
                        >
                          <Pencil className="h-3.5 w-3.5 shrink-0" />
                          <span>Edit</span>
                        </button>
                        {u.id !== currentUser.id && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(u)}
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 shrink-0"
                            title="Hapus user"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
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
                {editingUser ? 'Edit Akun User' : 'Tambah Akun Guru / Admin'}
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
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="user-name">
                  Nama Lengkap
                </label>
                <input
                  id="user-name"
                  type="text"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Budi Santoso, S.Pd"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="user-email">
                  Username
                </label>
                <input
                  id="user-email"
                  type="text"
                  required
                  spellCheck={false}
                  value={email}
                  onChange={(e) => setEmail(e.target.value.replace(/\s+/g, ''))}
                  placeholder="Masukkan Username"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Cukup isi username singkat tanpa domain email (contoh: <span className="font-mono">admin</span> atau <span className="font-mono">gurupiket</span>).
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="user-phone">
                  No. WhatsApp (Untuk konfirmasi absensi wali kelas)
                </label>
                <input
                  id="user-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Contoh: 081234567890"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="user-role">
                  Peran
                </label>
                <select
                  id="user-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                >
                  <option value="teacher">Guru / Wali Kelas (Lihat data & cetak laporan)</option>
                  <option value="piket">Guru Piket (Kiosk, absensi manual & kartu RFID)</option>
                  <option value="admin">Administrator (Akses penuh)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="user-password">
                  Password {editingUser ? '(Kosongkan jika tidak diubah)' : '(Min. 6 karakter)'}
                </label>
                <input
                  id="user-password"
                  type="password"
                  required={!editingUser}
                  minLength={editingUser && password.length === 0 ? undefined : 6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={editingUser ? '••••••••' : 'Minimal 6 karakter'}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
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
                  {saving ? 'Menyimpan...' : 'Simpan User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Akun User?"
        description={`Akun "${deleteTarget?.name || ''}" (${deleteTarget?.email || ''}) tidak akan bisa login lagi ke dashboard.`}
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
