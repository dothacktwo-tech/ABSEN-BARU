import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  Check,
  Eye,
  EyeOff,
  Megaphone,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type { AnnouncementCategory, AnnouncementItem } from '../types';

const CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  penting: 'Penting',
  akademik: 'Akademik',
  kegiatan: 'Kegiatan',
  umum: 'Umum',
};

const CATEGORY_TEXT_CLASS: Record<AnnouncementCategory, string> = {
  penting: 'text-rose-700 font-semibold',
  akademik: 'text-sky-700 font-semibold',
  kegiatan: 'text-emerald-700 font-semibold',
  umum: 'text-slate-600 font-semibold',
};

function formatDateTimeID(raw: string): string {
  if (!raw) return '-';
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const [datePart, timePartRaw] = normalized.split('T');
  const parsed = new Date(`${datePart}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return raw;
  const formattedDate = new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
  const timePart = timePartRaw ? timePartRaw.replace(/Z.*$/, '').slice(0, 5) : '';
  return timePart ? `${formattedDate} · ${timePart} WIB` : formattedDate;
}

interface AnnouncementSummary {
  total: number;
  active: number;
  important: number;
  hidden: number;
}

export function AnnouncementsView() {
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [serverSummary, setServerSummary] = useState<AnnouncementSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | AnnouncementCategory>('all');
  const [selectedPreviewId, setSelectedPreviewId] = useState<number | null>(null);
  const [simulatingToast, setSimulatingToast] = useState(false);
  const [toastCountdown, setToastCountdown] = useState(3);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<AnnouncementItem | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<AnnouncementCategory>('penting');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  // Inline delete confirmation
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadAnnouncements = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);
      const query = params.toString();
      const res = await apiFetch<{
        items: AnnouncementItem[];
        summary?: AnnouncementSummary;
      }>(`/api/announcements${query ? `?${query}` : ''}`);
      setItems(res.items);
      if (res.summary) {
        setServerSummary(res.summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar pengumuman.');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, statusFilter]);

  useEffect(() => {
    void loadAnnouncements();
  }, [loadAnnouncements]);

  // 3-second simulated toast countdown for admin preview
  useEffect(() => {
    if (!simulatingToast) return;
    setToastCountdown(3);
    const interval = window.setInterval(() => {
      setToastCountdown((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          setSimulatingToast(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [simulatingToast]);

  const filteredItems = useMemo(() => {
    if (categoryFilter === 'all') return items;
    return items.filter((item) => item.category === categoryFilter);
  }, [items, categoryFilter]);

  const summary = useMemo(() => {
    if (serverSummary) return serverSummary;
    const active = items.filter((item) => item.is_active !== false).length;
    const important = items.filter(
      (item) => item.is_active !== false && item.category === 'penting'
    ).length;
    const hidden = items.length - active;
    return { total: items.length, active, important, hidden };
  }, [serverSummary, items]);

  const previewItem = useMemo(() => {
    if (selectedPreviewId !== null) {
      const found = items.find((item) => item.id === selectedPreviewId);
      if (found) return found;
    }
    return items.find((item) => item.is_active !== false) ?? items[0] ?? null;
  }, [items, selectedPreviewId]);

  function openCreateModal() {
    setEditingItem(null);
    setTitle('');
    setContent('');
    setCategory('penting');
    setIsActive(true);
    setFormError('');
    setModalOpen(true);
  }

  function openEditModal(item: AnnouncementItem) {
    setEditingItem(item);
    setTitle(item.title);
    setContent(item.content);
    setCategory(item.category);
    setIsActive(item.is_active !== false);
    setFormError('');
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (trimmedTitle.length < 3) {
      setFormError('Judul pengumuman minimal 3 karakter.');
      return;
    }
    if (trimmedContent.length < 5) {
      setFormError('Isi pengumuman minimal 5 karakter.');
      return;
    }

    setSaving(true);
    try {
      if (editingItem) {
        const saved = await apiFetch<{ item: AnnouncementItem }>(
          `/api/announcements/${editingItem.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              title: trimmedTitle,
              content: trimmedContent,
              category,
              is_active: isActive,
            }),
          }
        );
        setItems((prev) => prev.map((it) => (it.id === editingItem.id ? saved.item : it)));
        setServerSummary(null);
        setSelectedPreviewId(saved.item.id);
        setFeedback('Pengumuman berhasil diperbarui.');
      } else {
        const saved = await apiFetch<{ item: AnnouncementItem }>('/api/announcements', {
          method: 'POST',
          body: JSON.stringify({
            title: trimmedTitle,
            content: trimmedContent,
            category,
            is_active: isActive,
          }),
        });
        setItems((prev) => [saved.item, ...prev]);
        setServerSummary(null);
        setSelectedPreviewId(saved.item.id);
        if (statusFilter !== 'all' && ((isActive && statusFilter === 'inactive') || (!isActive && statusFilter === 'active'))) {
          setStatusFilter('all');
        }
        if (categoryFilter !== 'all' && categoryFilter !== category) {
          setCategoryFilter('all');
        }
        setFeedback('Pengumuman baru berhasil diterbitkan ke dashboard siswa.');
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan pengumuman.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(item: AnnouncementItem) {
    setBusyId(item.id);
    setFeedback('');
    setError('');
    try {
      const nextActive = item.is_active === false;
      const saved = await apiFetch<{ item: AnnouncementItem }>(`/api/announcements/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: item.title,
          content: item.content,
          category: item.category,
          is_active: nextActive,
        }),
      });
      setItems((prev) => prev.map((it) => (it.id === item.id ? saved.item : it)));
      setServerSummary(null);
      setFeedback(
        nextActive
          ? `Pengumuman "${item.title}" kini aktif tampil di dashboard siswa.`
          : `Pengumuman "${item.title}" disembunyikan dari dashboard siswa.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status pengumuman.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: number) {
    setBusyId(id);
    setFeedback('');
    setError('');
    try {
      await apiFetch(`/api/announcements/${id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((it) => it.id !== id));
      setServerSummary(null);
      setConfirmDeleteId(null);
      if (selectedPreviewId === id) {
        setSelectedPreviewId(null);
      }
      setFeedback('Pengumuman berhasil dihapus.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus pengumuman.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5 sm:space-y-6 min-w-0">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 sm:gap-4">
        <div className="min-w-0 sm:flex-1">
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 break-words">
            Pengumuman Sekolah
          </h1>
          <p className="mt-1 text-xs text-slate-500 max-w-2xl leading-relaxed break-words">
            Kelola informasi resmi sekolah. Pengumuman aktif muncul otomatis sebagai notifikasi toast 3 detik saat siswa login, lalu tampil di area pengumuman paling atas dashboard siswa.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all w-full sm:w-auto whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>Buat Pengumuman</span>
        </button>
      </div>

      {/* 3-Metric Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="min-w-0 rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-emerald-500 to-teal-500" />
          <div className="px-4 py-3.5">
            <div className="text-[11.5px] font-semibold text-slate-500 break-words">Pengumuman Aktif</div>
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="text-2xl font-extrabold text-emerald-700 tabular-nums">{summary.active}</span>
              <span className="text-[11.5px] font-medium text-emerald-700 break-words">
                Tampil di portal siswa
              </span>
            </div>
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-rose-500 to-amber-500" />
          <div className="px-4 py-3.5">
            <div className="text-[11.5px] font-semibold text-slate-500 break-words">
              Kategori Penting (Aktif)
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="text-2xl font-extrabold text-rose-700 tabular-nums">{summary.important}</span>
              <span className="text-[11.5px] font-medium text-rose-700 break-words">
                Prioritas notifikasi
              </span>
            </div>
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-slate-400 to-slate-500" />
          <div className="px-4 py-3.5">
            <div className="text-[11.5px] font-semibold text-slate-500 break-words">
              Disembunyikan / Arsip
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="text-2xl font-extrabold text-slate-700 tabular-nums">{summary.hidden}</span>
              <span className="text-[11.5px] font-medium text-slate-500 break-words">
                Tidak tampil ke siswa
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Feedback / Error Notices */}
      {feedback && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <Check className="h-4 w-4 shrink-0 mt-0.5" />
            <span className="break-words [overflow-wrap:anywhere]">{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback('')}
            className="rounded-md p-1 text-emerald-600 hover:bg-emerald-100 shrink-0"
            aria-label="Tutup pesan"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 break-words [overflow-wrap:anywhere]">
          {error}
        </div>
      )}

      {/* Search, Status & Category Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
          <div className="relative w-full sm:flex-1 sm:max-w-sm min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari judul atau isi pengumuman..."
              className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | AnnouncementCategory)}
            aria-label="Filter kategori pengumuman"
            className="w-full sm:w-auto rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-sky-500 focus:outline-none"
          >
            <option value="all">Semua Kategori</option>
            <option value="penting">Penting</option>
            <option value="akademik">Akademik</option>
            <option value="kegiatan">Kegiatan</option>
            <option value="umum">Umum</option>
          </select>
        </div>

        <div className="flex flex-wrap sm:inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 w-full sm:w-auto">
          {(
            [
              { id: 'all', label: 'Semua' },
              { id: 'active', label: 'Aktif' },
              { id: 'inactive', label: 'Disembunyikan' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`flex-1 sm:flex-none rounded-md px-3 py-1.5 text-xs font-medium text-center transition-colors ${
                statusFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content Grid: List (Left) + Live Student Preview (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Announcements List */}
        <div className="min-w-0 xl:col-span-8 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
          {loading ? (
            <div className="divide-y divide-slate-100">
              {[1, 2, 3].map((idx) => (
                <div key={idx} className="p-4 sm:p-5 animate-pulse space-y-2.5">
                  <div className="h-4 w-1/3 rounded bg-slate-200" />
                  <div className="h-3 w-4/5 rounded bg-slate-100" />
                  <div className="h-3 w-2/5 rounded bg-slate-100" />
                </div>
              ))}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-5 py-12 sm:px-6 sm:py-14 text-center space-y-3">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
                <Megaphone className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 break-words">
                  Belum ada pengumuman yang sesuai
                </h2>
                <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto leading-relaxed break-words">
                  Ubah filter pencarian atau tambahkan pengumuman sekolah baru untuk ditampilkan ke seluruh siswa.
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-4 py-2 text-xs font-semibold text-white transition-all whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>Buat Pengumuman Baru</span>
              </button>
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const active = item.is_active !== false;
              const isBusy = busyId === item.id;
              const confirmingDelete = confirmDeleteId === item.id;
              const isPreviewSelected = previewItem?.id === item.id;

              return (
                <article
                  key={item.id}
                  onClick={() => setSelectedPreviewId(item.id)}
                  className={`p-4 sm:p-5 transition-colors cursor-pointer ${
                    isPreviewSelected
                      ? 'bg-sky-50/45'
                      : !active
                        ? 'bg-slate-50/40 hover:bg-slate-50'
                        : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3 md:gap-4">
                    <div className="min-w-0 md:flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                        <span className="font-mono font-bold text-slate-400">#{idx + 1}</span>
                        <span aria-hidden="true">·</span>
                        <span className={CATEGORY_TEXT_CLASS[item.category]}>
                          {CATEGORY_LABELS[item.category]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={active ? 'text-emerald-700 font-medium' : 'text-slate-400 font-medium'}>
                          {active ? 'Tampil di Portal Siswa' : 'Disembunyikan'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatDateTimeID(item.updated_at || item.created_at)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="break-words [overflow-wrap:anywhere]">
                          Oleh {item.created_by_name}
                        </span>
                      </div>

                      <h2 className="text-sm font-bold text-slate-900 leading-snug break-words [overflow-wrap:anywhere]">
                        {item.title}
                      </h2>
                      <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                        {item.content}
                      </p>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-1.5 shrink-0 pt-1 md:pt-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleActive(item)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                          active
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {active ? <Eye className="h-3.5 w-3.5 shrink-0" /> : <EyeOff className="h-3.5 w-3.5 shrink-0" />}
                        <span>{active ? 'Aktif' : 'Nonaktif'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openEditModal(item)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors whitespace-nowrap shrink-0"
                        title="Edit pengumuman"
                      >
                        <Pencil className="h-3.5 w-3.5 shrink-0" />
                        <span>Edit</span>
                      </button>

                      {confirmingDelete ? (
                        <div className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDelete(item.id)}
                            className="rounded px-2 py-0.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded px-1.5 py-0.5 text-xs font-medium text-slate-600 hover:bg-white whitespace-nowrap"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="rounded-lg border border-slate-200 bg-white hover:border-rose-200 hover:bg-rose-50 p-1.5 text-slate-500 hover:text-rose-600 transition-colors shrink-0"
                          title="Hapus pengumuman"
                          aria-label={`Hapus pengumuman ${item.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {/* Live Student Portal Preview Panel */}
        <aside className="min-w-0 xl:col-span-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 break-words">
              Pratinjau Tampilan Siswa
            </h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500 leading-relaxed break-words">
              Pilih pengumuman pada daftar untuk melihat tampilannya di portal siswa secara penuh tanpa terpotong.
            </p>
          </div>

          {previewItem ? (
            <div className="space-y-4 min-w-0">
              {/* Step 1: 3-second Login Toast Preview */}
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 break-words">
                    1. Notifikasi Toast Login (3 Detik)
                  </span>
                  <button
                    type="button"
                    onClick={() => setSimulatingToast(true)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-900 shrink-0"
                  >
                    <Play className="h-3 w-3 shrink-0" />
                    <span>{simulatingToast ? `Tutup ${toastCountdown}d...` : 'Simulasikan'}</span>
                  </button>
                </div>

                <div
                  className={`rounded-xl border p-3.5 transition-all min-w-0 ${
                    simulatingToast
                      ? 'border-sky-300 bg-sky-50/70 ring-2 ring-sky-200/70'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
                      <BellRing className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[11px] break-words ${CATEGORY_TEXT_CLASS[previewItem.category]}`}>
                          {CATEGORY_LABELS[previewItem.category]}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSimulatingToast(false)}
                          className="text-slate-400 hover:text-slate-700 shrink-0"
                          aria-label="Tutup pratinjau toast"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900 leading-snug break-words [overflow-wrap:anywhere]">
                        {previewItem.title}
                      </div>
                      <p className="mt-1 text-[11.5px] text-slate-600 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                        {previewItem.content}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-sky-500 transition-all duration-1000"
                      style={{
                        width: simulatingToast ? `${(toastCountdown / 3) * 100}%` : '100%',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Step 2: Top Student Announcement Box Preview */}
              <div className="space-y-2 border-t border-slate-100 pt-4 min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 break-words">
                  2. Area Pengumuman (Setelah Profil Siswa)
                </span>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-slate-500">
                    <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                      <Megaphone className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                      <span>Pengumuman Sekolah</span>
                    </span>
                    <span className="tabular-nums">
                      {formatDateTimeID(previewItem.updated_at || previewItem.created_at)}
                    </span>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3 space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                      <span className={CATEGORY_TEXT_CLASS[previewItem.category]}>
                        {CATEGORY_LABELS[previewItem.category]}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-500 break-words [overflow-wrap:anywhere]">
                        Oleh {previewItem.created_by_name}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-slate-900 leading-snug break-words [overflow-wrap:anywhere]">
                      {previewItem.title}
                    </div>
                    <p className="text-[11.5px] text-slate-600 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                      {previewItem.content}
                    </p>
                  </div>
                  {previewItem.is_active === false && (
                    <p className="text-[11px] font-medium text-amber-700 leading-relaxed break-words">
                      Catatan: Pengumuman ini berstatus Disembunyikan sehingga belum terlihat oleh siswa.
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-5 text-center text-xs text-slate-500 break-words">
              Belum ada pengumuman untuk dipratinjau.
            </div>
          )}
        </aside>
      </div>

      {/* Create / Edit Announcement Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-bold text-slate-900 break-words">
                  {editingItem ? 'Edit Pengumuman' : 'Buat Pengumuman Baru'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed break-words">
                  Tampil otomatis sebagai notifikasi 3 detik saat siswa login dan di papan pengumuman siswa.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
                aria-label="Tutup modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 break-words">
                {formError}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="ann-title">
                  Judul Pengumuman
                </label>
                <input
                  id="ann-title"
                  type="text"
                  required
                  maxLength={140}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Contoh: Jadwal Penilaian Tengah Semester Genap"
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="ann-cat">
                    Kategori
                  </label>
                  <select
                    id="ann-cat"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as AnnouncementCategory)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  >
                    <option value="penting">Penting</option>
                    <option value="akademik">Akademik</option>
                    <option value="kegiatan">Kegiatan</option>
                    <option value="umum">Umum</option>
                  </select>
                </div>

                <div className="flex items-end">
                  <label className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-slate-700">Status Aktif</span>
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                    />
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="ann-content">
                  Isi Pengumuman
                </label>
                <textarea
                  id="ann-content"
                  required
                  rows={4}
                  maxLength={1500}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Tuliskan detail informasi, tanggal, waktu, atau instruksi untuk seluruh siswa..."
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 leading-relaxed focus:border-sky-500 focus:outline-none resize-y"
                />
                <div className="mt-1 text-right text-[11px] text-slate-400 tabular-nums">
                  {content.length} / 1500 karakter
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap"
                >
                  {saving ? 'Menyimpan...' : editingItem ? 'Simpan Perubahan' : 'Terbitkan Pengumuman'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
