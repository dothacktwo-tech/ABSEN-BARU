import { useState } from 'react';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, Save } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MenuItemConfig } from '../types';
import { getMenuCategoryLabel } from './Sidebar';

interface MenuManagerViewProps {
  menuItems: MenuItemConfig[];
  onMenuSaved: (items: MenuItemConfig[]) => void;
}

export function MenuManagerView({ menuItems, onMenuSaved }: MenuManagerViewProps) {
  const [draft, setDraft] = useState<MenuItemConfig[]>(() =>
    [...menuItems].sort((a, b) => a.order - b.order)
  );
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  function moveItem(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= draft.length) return;
    const copy = [...draft];
    const [removed] = copy.splice(index, 1);
    copy.splice(target, 0, removed);
    setDraft(copy.map((item, idx) => ({ ...item, order: idx + 1 })));
    setSavedMsg('');
  }

  function toggleVisible(id: string) {
    // Keep Dashboard & Kelola Menu always accessible so admin cannot lock themselves out
    if (id === 'dashboard' || id === 'menu-manager') return;
    setDraft((prev) =>
      prev.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item))
    );
    setSavedMsg('');
  }

  function updateLabel(id: string, label: string) {
    setDraft((prev) => prev.map((item) => (item.id === id ? { ...item, label } : item)));
    setSavedMsg('');
  }

  async function handleSave() {
    setSaving(true);
    setSavedMsg('');
    try {
      const res = await apiFetch<{ items: MenuItemConfig[] }>('/api/menu', {
        method: 'PUT',
        body: JSON.stringify({ items: draft }),
      });
      onMenuSaved(res.items);
      setDraft(res.items);
      setSavedMsg('Susunan dan visibilitas menu sidebar berhasil disimpan.');
    } catch (err) {
      console.error('Failed to save menu config:', err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Kelola Menu Sidebar</h1>
          <p className="mt-1 text-xs text-slate-500">
            Atur urutan, label tampilan, dan visibilitas menu navigasi di sisi kiri aplikasi.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-2 rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Menyimpan...' : 'Simpan Susunan Menu'}
        </button>
      </div>

      {savedMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <Check className="h-4 w-4 shrink-0" />
          <span>{savedMsg}</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
        {draft.map((item, idx) => {
          const locked = item.id === 'dashboard' || item.id === 'menu-manager';
          return (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                <span className="w-6 text-center font-mono text-xs text-slate-400 tabular-nums">
                  {idx + 1}.
                </span>
                <input
                  type="text"
                  value={item.label}
                  onChange={(e) => updateLabel(item.id, e.target.value)}
                  className="w-full max-w-xs rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
                />
                <span className="text-[11px] text-slate-400 hidden sm:inline">
                  <span className="font-semibold text-sky-600">{getMenuCategoryLabel(item.id)}</span>
                  {' · '}
                  {item.roles
                    .map((r) =>
                      r === 'admin' ? 'Admin' : r === 'piket' ? 'Guru Piket' : 'Wali Kelas'
                    )
                    .join(' · ')}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveItem(idx, -1)}
                  className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  title="Naikkan"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === draft.length - 1}
                  onClick={() => moveItem(idx, 1)}
                  className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  title="Turunkan"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => toggleVisible(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                    item.visible
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-slate-100 text-slate-500'
                  }`}
                >
                  {item.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  {item.visible ? 'Tampil' : 'Sembunyi'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
