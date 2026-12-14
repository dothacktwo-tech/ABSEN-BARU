export type UserRole = 'admin' | 'teacher' | 'piket';
export type AuthRole = UserRole | 'student';
export type StudentGender = 'L' | 'P';
export type AttendanceStatus = 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: AuthRole;
  nisn?: string;
  username?: string;
  class_id?: number | null;
  class_name?: string;
  gender?: StudentGender;
  rfid_uid?: string | null;
}

export interface MenuItemConfig {
  id: string;
  label: string;
  icon: string;
  visible: boolean;
  order: number;
  roles: UserRole[];
}

export interface DayScheduleStatus {
  isHoliday: boolean;
  reason: string;
  category: 'holiday' | 'off_day' | 'school_day';
}

export interface HolidayItem {
  id: number;
  date: string;
  name: string;
  category: 'nasional' | 'sekolah' | 'dapodik';
}

export interface DashboardKpis {
  totalStudents: number;
  totalClasses: number;
  hadirHariIni: number;
  tepatWaktu: number;
  terlambat: number;
  izinSakit: number;
  alpa: number;
  belumAbsen: number;
  sudahPulang?: number;
  belumPulang?: number;
}

export interface TapEvent {
  id: number;
  rfid_uid?: string;
  student_id?: number | null;
  student_name: string;
  class_name: string;
  action: string;
  status: 'success' | 'rejected' | 'error';
  attendance_status: string;
  message: string;
  tap_time: string;
  tap_date?: string;
  late_minutes?: number | null;
  late_detail?: string | null;
}

export interface AttendanceRecord {
  id: number;
  student_id?: number;
  nisn: string;
  full_name: string;
  rfid_uid: string | null;
  class_name: string;
  date: string;
  check_in_time: string | null;
  check_out_time: string | null;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
  notes: string;
  late_minutes?: number | null;
  late_detail?: string | null;
}

export interface StudentAttendanceSummary {
  student_id: number;
  nisn: string;
  full_name: string;
  rfid_uid: string | null;
  class_name: string;
  effective_days: number;
  hadir: number;
  terlambat: number;
  izin: number;
  sakit: number;
  alpa: number;
  belum_absen: number;
  total_masuk: number;
  percentage: number;
}

export interface ClassItem {
  id: number;
  class_name: string;
  homeroom_teacher_id: number | null;
  homeroom_teacher_name: string | null;
  homeroom_teacher_phone?: string;
  student_count: number;
}

export type CardIssueReason = '' | 'kartu_hilang' | 'kartu_ketinggalan';

export interface StudentItem {
  id: number;
  nisn: string;
  username?: string;
  full_name: string;
  gender: StudentGender;
  class_id: number | null;
  class_name: string;
  rfid_uid: string | null;
  parent_phone: string;
  is_active: boolean;
  missed_card_count?: number;
  deactivated_reason?: string;
  has_custom_password?: boolean;
  password_verified_at?: string | null;
  has_pending_password?: boolean;
  pending_password_requested_at?: string | null;
  has_pending_reactivation?: boolean;
  reactivation_requested_at?: string | null;
  reactivation_note?: string;
}

export interface StudentPasswordRequest {
  id: number;
  nisn: string;
  username?: string;
  full_name: string;
  class_name: string;
  pending_password_requested_at: string;
  auto_verify_at?: string | null;
}

export interface StudentReactivationRequest {
  id: number;
  nisn: string;
  username?: string;
  full_name: string;
  class_name: string;
  deactivated_reason: string;
  deactivated_reason_label?: string;
  reactivation_note: string;
  reactivation_requested_at: string;
  auto_verify_at?: string | null;
}

export interface ManualRosterItem {
  student_id: number;
  nisn: string;
  full_name: string;
  rfid_uid: string | null;
  class_id: number | null;
  class_name: string;
  is_active: boolean;
  missed_card_count: number;
  deactivated_reason: string;
  log_id: number | null;
  check_in_time: string | null;
  check_out_time: string | null;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa' | null;
  card_issue_reason: CardIssueReason;
  notes: string;
  is_locked: boolean;
  late_minutes?: number | null;
  late_detail?: string | null;
}

export interface AppSettings {
  school_name: string;
  school_address?: string;
  created_by?: string;
  check_in_limit: string;
  check_out_start: string;
  school_days?: number[];
  holidays?: HolidayItem[];
  device_token?: string;
  token_from_env?: boolean;
  student_login_token?: string;
  student_login_token_date?: string;
  student_idle_timeout_minutes?: number;
  password_change_deadline_hours?: number;
}

export interface UserItem {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  phone?: string;
  created_at?: string;
}

export interface KioskAbsentStudent {
  id: number;
  nisn: string;
  full_name: string;
  class_id: number | null;
  class_name: string;
  rfid_uid: string | null;
  homeroom_teacher_id: number | null;
  homeroom_teacher_name: string | null;
  homeroom_teacher_phone: string;
}

export interface KioskHomeroomAbsentGroup {
  class_id: number | null;
  class_name: string;
  homeroom_teacher_id: number | null;
  homeroom_teacher_name: string | null;
  homeroom_teacher_phone: string;
  absent_count: number;
  students: Array<{
    id: number;
    nisn: string;
    full_name: string;
  }>;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ClassOption {
  id: number;
  class_name: string;
}

export type StudentPeriodType = 'daily' | 'weekly' | 'monthly';

export interface StudentTimelineDay {
  date: string;
  isHoliday: boolean;
  holidayReason: string;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa' | null;
  check_in_time: string | null;
  check_out_time: string | null;
}

export interface StudentLogItem {
  id: number;
  date: string;
  check_in_time: string | null;
  check_out_time: string | null;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
  notes: string;
  late_minutes?: number | null;
  late_detail?: string | null;
}

export interface StudentLeaderboardItem {
  rank: number;
  full_name: string;
  class_name: string;
  gender: StudentGender;
  hadir: number;
  terlambat: number;
  total_masuk: number;
  effective_days: number;
  percentage: number;
  avg_check_in: string | null;
  isCurrentStudent: boolean;
}

export type AnnouncementCategory = 'umum' | 'penting' | 'akademik' | 'kegiatan';

export interface AnnouncementItem {
  id: number;
  title: string;
  content: string;
  category: AnnouncementCategory;
  is_active?: boolean;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface StudentDashboardResponse {
  schoolName: string;
  checkInLimit: string;
  checkOutStart: string;
  studentIdleTimeoutMinutes?: number;
  serverDate: string;
  serverTime: string;
  todayStatus: DayScheduleStatus;
  student: {
    id: number;
    nisn: string;
    full_name: string;
    class_name: string;
    gender: StudentGender;
    rfid_uid: string | null;
    is_active?: boolean;
    deactivated_reason?: string;
    deactivated_reason_label?: string;
    reactivation_requested_at?: string | null;
    reactivation_note?: string;
    reactivation_auto_verify_at?: string | null;
    missed_card_count?: number;
    pending_password_change?: boolean;
    pending_password_requested_at?: string | null;
    pending_password_auto_verify_at?: string | null;
    password_change_required?: boolean;
    first_login_at?: string | null;
    password_change_deadline_at?: string | null;
    password_change_total_ms?: number;
    password_change_deadline_hours?: number;
  };
  period: {
    type: StudentPeriodType;
    label: string;
    startDate: string;
    endDate: string;
    effectiveDays: number;
    holidayDays: number;
  };
  todayLog: StudentLogItem | null;
  summary: {
    effective_days: number;
    hadir: number;
    terlambat: number;
    izin: number;
    sakit: number;
    alpa: number;
    belum_absen: number;
    total_masuk: number;
    percentage: number;
  };
  timeline: StudentTimelineDay[];
  logs: StudentLogItem[];
  pagination: PaginationMeta;
  ranking: {
    available?: boolean;
    minDays?: number;
    elapsedDays?: number;
    remainingDays?: number;
    firstAttendanceDate?: string | null;
    unlockDate?: string | null;
    totalStudents: number;
    myRank: {
      rank: number;
      inTopTen: boolean;
      hadir: number;
      terlambat: number;
      total_masuk: number;
      effective_days: number;
      percentage: number;
      avg_check_in: string | null;
    };
    topTen: StudentLeaderboardItem[];
  };
  announcements?: AnnouncementItem[];
}

export interface StudentReportStats {
  total: number;
  activeCount: number;
  inactiveCount: number;
  defaultPasswordCount: number;
  customPasswordCount: number;
  registeredRfidCount: number;
}

export interface StudentReportRow {
  id: number;
  nisn: string;
  username: string;
  full_name: string;
  gender: StudentGender;
  class_id: number | null;
  class_name: string;
  rfid_uid: string | null;
  parent_phone: string;
  is_active: boolean;
  has_custom_password: boolean;
  has_pending_password: boolean;
  password_verified_at: string | null;
  password_type: 'default_nisn' | 'custom_encrypted';
  account_password: string | null;
}



