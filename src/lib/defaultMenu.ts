import type { MenuItemConfig } from '../types';

export const DEFAULT_MENU_ITEMS: MenuItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'LayoutGrid', visible: true, order: 1, roles: ['admin', 'piket', 'teacher'] },
  { id: 'classes', label: 'Data Kelas', icon: 'School', visible: true, order: 2, roles: ['admin', 'piket', 'teacher'] },
  { id: 'students', label: 'Data Siswa', icon: 'Users', visible: true, order: 3, roles: ['admin', 'piket', 'teacher'] },
  { id: 'manual', label: 'Absensi Manual', icon: 'CalendarCheck', visible: true, order: 4, roles: ['admin', 'piket'] },
  { id: 'users', label: 'Data User', icon: 'UserCog', visible: true, order: 5, roles: ['admin'] },
  { id: 'announcements', label: 'Pengumuman', icon: 'Megaphone', visible: true, order: 6, roles: ['admin'] },
  { id: 'reports', label: 'Rekap Absensi', icon: 'ClipboardList', visible: true, order: 7, roles: ['admin', 'piket', 'teacher'] },
  { id: 'student-reports', label: 'Laporan Data Siswa', icon: 'FileText', visible: true, order: 8, roles: ['admin'] },
  { id: 'analytics', label: 'Analitik & Grafik', icon: 'BarChart3', visible: true, order: 9, roles: ['admin', 'piket', 'teacher'] },
  { id: 'settings', label: 'Pengaturan Absensi', icon: 'Clock', visible: true, order: 10, roles: ['admin'] },
  { id: 'supabase', label: 'Pengaturan Supabase', icon: 'Database', visible: true, order: 11, roles: ['admin'] },
  { id: 'menu-manager', label: 'Kelola Menu', icon: 'SlidersHorizontal', visible: true, order: 12, roles: ['admin'] },
];
