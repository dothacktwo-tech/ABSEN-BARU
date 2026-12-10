import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  CalendarCheck,
  ChevronDown,
  ClipboardList,
  Clock,
  Database,
  FileText,
  LayoutGrid,
  LogOut,
  Megaphone,
  School,
  SlidersHorizontal,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, MenuItemConfig } from '../types';

interface SidebarProps {
  schoolName: string;
  user: AuthUser;
  menuItems: MenuItemConfig[];
  activePage: string;
  onSelectPage: (pageId: string) => void;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutGrid,
  School,
  Users,
  CalendarCheck,
  UserCog,
  Megaphone,
  ClipboardList,
  FileText,
  BarChart3,
  Clock,
  Database,
  SlidersHorizontal,
};

const MENU_ACCENTS: Record<string, { iconBg: string; iconColor: string }> = {
  dashboard: { iconBg: 'bg-sky-50 group-hover:bg-sky-100/80', iconColor: 'text-sky-600' },
  classes: { iconBg: 'bg-indigo-50 group-hover:bg-indigo-100/80', iconColor: 'text-indigo-600' },
  students: { iconBg: 'bg-violet-50 group-hover:bg-violet-100/80', iconColor: 'text-violet-600' },
  manual: { iconBg: 'bg-emerald-50 group-hover:bg-emerald-100/80', iconColor: 'text-emerald-600' },
  users: { iconBg: 'bg-blue-50 group-hover:bg-blue-100/80', iconColor: 'text-blue-600' },
  announcements: { iconBg: 'bg-amber-50 group-hover:bg-amber-100/80', iconColor: 'text-amber-600' },
  reports: { iconBg: 'bg-teal-50 group-hover:bg-teal-100/80', iconColor: 'text-teal-600' },
  'student-reports': { iconBg: 'bg-sky-50 group-hover:bg-sky-100/80', iconColor: 'text-sky-700' },
  analytics: { iconBg: 'bg-rose-50 group-hover:bg-rose-100/80', iconColor: 'text-rose-600' },
  settings: { iconBg: 'bg-orange-50 group-hover:bg-orange-100/80', iconColor: 'text-orange-600' },
  supabase: { iconBg: 'bg-cyan-50 group-hover:bg-cyan-100/80', iconColor: 'text-cyan-600' },
  'menu-manager': { iconBg: 'bg-fuchsia-50 group-hover:bg-fuchsia-100/80', iconColor: 'text-fuchsia-600' },
};

export interface MenuCategoryDefinition {
  id: string;
  label: string;
  itemIds: string[];
}

export const MENU_CATEGORIES: MenuCategoryDefinition[] = [
  {
    id: 'utama',
    label: 'Utama & Operasional',
    itemIds: ['dashboard', 'manual', 'announcements'],
  },
  {
    id: 'master',
    label: 'Data Master',
    itemIds: ['classes', 'students', 'users'],
  },
  {
    id: 'laporan',
    label: 'Laporan & Analitik',
    itemIds: ['reports', 'student-reports', 'analytics'],
  },
  {
    id: 'sistem',
    label: 'Pengaturan Sistem',
    itemIds: ['settings', 'supabase', 'menu-manager'],
  },
];

export function getMenuCategoryLabel(menuId: string): string {
  const found = MENU_CATEGORIES.find((cat) => cat.itemIds.includes(menuId));
  return found ? found.label : 'Lainnya';
}

export function Sidebar({
  schoolName,
  user,
  menuItems,
  activePage,
  onSelectPage,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});

  const visibleItems = useMemo(
    () =>
      menuItems
        .filter(
          (item) =>
            item.visible &&
            (user.role === 'admin' || user.role === 'teacher' || user.role === 'piket') &&
            item.roles.includes(user.role)
        )
        .sort((a, b) => a.order - b.order),
    [menuItems, user.role]
  );

  const groupedCategories = useMemo(() => {
    const groups: Array<{ id: string; label: string; items: MenuItemConfig[] }> = [];
    const assignedIds = new Set<string>();

    for (const cat of MENU_CATEGORIES) {
      const catItems = visibleItems.filter((item) => cat.itemIds.includes(item.id));
      if (catItems.length > 0) {
        catItems.forEach((item) => assignedIds.add(item.id));
        groups.push({ id: cat.id, label: cat.label, items: catItems });
      }
    }

    const uncategorized = visibleItems.filter((item) => !assignedIds.has(item.id));
    if (uncategorized.length > 0) {
      groups.push({ id: 'lainnya', label: 'Lainnya', items: uncategorized });
    }

    return groups;
  }, [visibleItems]);

  // Ensure the category containing the currently active page is always expanded
  useEffect(() => {
    const activeCat = groupedCategories.find((g) => g.items.some((it) => it.id === activePage));
    if (activeCat && collapsedCategories[activeCat.id]) {
      setCollapsedCategories((prev) => ({ ...prev, [activeCat.id]: false }));
    }
  }, [activePage, groupedCategories, collapsedCategories]);

  function toggleCategory(catId: string) {
    setCollapsedCategories((prev) => ({
      ...prev,
      [catId]: !prev[catId],
    }));
  }

  const sidebarBody = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200/90 select-none">
      {/* Brand Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-slate-100">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-600 text-white shadow-xs">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-5 w-5"
              aria-hidden="true"
            >
              <path d="M7 3H5a2 2 0 0 0-2 2v2" />
              <path d="M17 3h2a2 2 0 0 1 2 2v2" />
              <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
              <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
              <path d="M8 12h8" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="truncate text-[14px] font-bold tracking-tight text-slate-900">
              {schoolName || 'SMAN 1 Lumbung'}
            </div>
            <div className="truncate text-[12px] font-medium text-sky-600">Absensi RFID</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
          aria-label="Tutup menu"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Categorized Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4" aria-label="Menu Utama">
        {groupedCategories.map((group, groupIndex) => {
          const isCollapsed = Boolean(collapsedCategories[group.id]);
          const hasActiveItem = group.items.some((it) => it.id === activePage);

          return (
            <div
              key={group.id}
              className={groupIndex > 0 ? 'pt-3 border-t border-slate-100' : undefined}
            >
              <button
                type="button"
                onClick={() => toggleCategory(group.id)}
                aria-expanded={!isCollapsed}
                className="w-full flex items-center justify-between gap-2 px-2.5 pb-1.5 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 hover:text-slate-600 transition-colors"
              >
                <span className={hasActiveItem ? 'text-sky-600' : undefined}>{group.label}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
                    isCollapsed ? '-rotate-90' : ''
                  }`}
                />
              </button>

              {!isCollapsed && (
                <div className="space-y-1">
                  {group.items.map((item) => {
                    const IconComponent = ICON_MAP[item.icon] || LayoutGrid;
                    const isActive = activePage === item.id;
                    const accent = MENU_ACCENTS[item.id] ?? {
                      iconBg: 'bg-slate-100',
                      iconColor: 'text-slate-600',
                    };

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectPage(item.id);
                          onCloseMobile();
                        }}
                        className={`group w-full flex items-center gap-3 px-2.5 py-2 rounded-xl text-[13.5px] transition-all whitespace-nowrap shrink-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 ${
                          isActive
                            ? 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white font-semibold shadow-sm'
                            : 'text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-900'
                        }`}
                      >
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            isActive
                              ? 'bg-white/20 text-white'
                              : `${accent.iconBg} ${accent.iconColor}`
                          }`}
                        >
                          <IconComponent className="h-[16px] w-[16px] shrink-0" />
                        </span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="border-t border-slate-100 bg-slate-50/70 p-3">
        <div className="flex items-center justify-between gap-2 px-1.5 py-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-xs font-bold text-white">
              {(user.name || 'A').trim().slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-slate-900">{user.name}</div>
              <div className="truncate text-[11.5px] font-medium text-slate-500">
                {user.role === 'admin'
                  ? 'Administrator'
                  : user.role === 'piket'
                    ? 'Guru Piket'
                    : 'Guru / Wali Kelas'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            title="Keluar"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 transition-colors shrink-0"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="print:hidden hidden lg:block w-[256px] shrink-0 h-screen sticky top-0">
        {sidebarBody}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="print:hidden fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[268px] max-w-[82vw] h-full">{sidebarBody}</aside>
        </div>
      )}
    </>
  );
}
