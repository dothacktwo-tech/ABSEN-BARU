import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import {
  requireAdmin,
  requireAnyAuth,
  requireAuth,
  requireRoles,
  requireStudent,
  signSessionToken,
  type AuthRequest,
  type AuthUser,
  type StaffRole,
} from '../auth.ts';
import {
  autoVerifyExpiredStudentRequests,
  buildAttendanceNotesWithLate,
  computeAutoVerifyIso,
  computeLateDetail,
  countEffectiveSchoolDays,
  db,
  DEFAULT_MENU_CONFIG,
  findAndDeactivateExpiredPasswordStudents,
  formatDeactivatedReasonLabelServer,
  formatStudentPasswordDeadlineLabel,
  getCheckInLimitSetting,
  getDayStatus,
  getJakartaDateTime,
  getSchoolDays,
  getStudentPasswordDeadlineHours,
  getStudentPasswordDeadlineMs,
  hashPassword,
  invalidateScheduleCache,
  verifyPassword,
  withLateInfo,
  type MenuItemConfig,
} from '../db.ts';
import {
  checkRateLimit,
  createRateLimitMiddleware,
  getClientIp,
  resetRateLimit,
} from '../security.ts';
import {
  deleteAnnouncementFromSupabase,
  deleteClassFromSupabase,
  deleteHolidayFromSupabase,
  deleteStudentFromSupabase,
  deleteStudentsBulkFromSupabase,
  deleteUserFromSupabase,
  executeSupabaseSchemaDDL,
  getSupabaseDetailedStatus,
  getSupabaseSchemaSql,
  migrateInitialDataToSupabase,
  mirrorAbsensiToSupabase,
  pingSupabaseHealth,
  pushPendingLocalChangesToSupabase,
  resetLogsAndHistoryInSupabase,
  serverSupabase,
  syncAnnouncementToSupabase,
  syncClassToSupabase,
  syncFromSupabaseToLocal,
  syncHolidayToSupabase,
  syncSettingsToSupabase,
  syncStudentToSupabase,
  syncUserToSupabase,
} from '../supabase.ts';
import { broadcastEvent } from '../ws.ts';
import { getActiveDeviceToken } from './rfid.ts';
import {
  computeTwoPhaseSwapPlan,
  resolveBulkImportMode,
  validateBulkStudentBatch,
  type BulkImportMode,
  type ExistingStudentRecord,
} from '../../src/lib/bulkStudentEngine.ts';

export const apiRouter = Router();

function enforceExpiredPasswordDeadlinesWithSync(studentId?: number, force = false): number[] {
  const deactivatedIds = findAndDeactivateExpiredPasswordStudents({ studentId, force });
  for (const id of deactivatedIds) {
    void syncStudentToSupabase(id);
  }
  return deactivatedIds;
}

function autoVerifyStudentRequestsWithSync(
  studentId?: number,
  force = false
): { verifiedPasswordIds: number[]; reactivatedIds: number[] } {
  const result = autoVerifyExpiredStudentRequests({ studentId, force });
  const changed = new Set<number>([...result.verifiedPasswordIds, ...result.reactivatedIds]);
  for (const id of changed) {
    void syncStudentToSupabase(id);
  }
  return result;
}

// Lightweight keep-alive endpoint for cron-job health checks (Supabase SELECT id FROM siswa LIMIT 1)
apiRouter.get('/health', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    db.prepare('SELECT id FROM students LIMIT 1').get();
    const sbHealth = await pingSupabaseHealth();
    res.json({
      status: 'ok',
      supabase: sbHealth.reachable ? (sbHealth.schemaReady ? 'connected' : 'reachable_schema_pending') : 'unconfigured',
    });
  } catch {
    res.status(503).json({ status: 'error' });
  }
});

const authSetupLimiter = createRateLimitMiddleware({
  namespace: 'auth-setup',
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
  message: 'Terlalu banyak percobaan aktivasi admin.',
});

const studentPasswordLimiter = createRateLimitMiddleware({
  namespace: 'student-password',
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
  message: 'Terlalu banyak percobaan ubah password.',
  keyFn: (req) => `${getClientIp(req)}:${(req as AuthRequest).user?.id ?? 'anon'}`,
});

function sanitizeStudentUsername(raw: unknown, fallbackNisn: string): { value: string; error?: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const candidate = trimmed.length > 0 ? trimmed : fallbackNisn;
  if (candidate.length < 3 || candidate.length > 40) {
    return { value: candidate, error: 'Username siswa wajib 3 sampai 40 karakter.' };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(candidate)) {
    return {
      value: candidate,
      error: 'Username siswa hanya boleh berisi huruf, angka, titik (.), garis bawah (_), atau tanda hubung (-).',
    };
  }
  return { value: candidate };
}

function csvSafeCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  const formulaPrefix = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${formulaPrefix.replace(/"/g, '""')}"`;
}

function parsePagination(
  req: Request,
  defaultLimit = 10,
  maxLimit = 100,
  pageKey = 'page',
  limitKey = 'limit'
): { page: number; limit: number; offset: number } {
  const rawPage = Number(req.query[pageKey]);
  const rawLimit = Number(req.query[limitKey]);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.max(1, Math.floor(rawLimit)))
      : defaultLimit;
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function buildPaginationMeta(page: number, limit: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    page: Math.min(page, totalPages),
    limit,
    total,
    totalPages,
  };
}

// ==========================================
// 1. AUTH & FIRST-RUN BOOTSTRAP
// ==========================================
apiRouter.get('/auth/status', async (_req, res) => {
  await Promise.race([
    syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
  const settings = db
    .prepare('SELECT school_name, school_address, created_by FROM settings WHERE id = 1')
    .get() as { school_name: string; school_address?: string; created_by?: string } | undefined;
  const isProduction = process.env.NODE_ENV === 'production';
  res.json({
    needsSetup: false,
    demoEnabled: !isProduction && process.env.ENABLE_DEMO_LOGIN === 'true',
    schoolName: settings?.school_name || 'SMAN 1 Lumbung',
    schoolAddress:
      settings?.school_address ||
      'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
    createdBy: settings?.created_by || 'Tim IT Sekolah',
  });
});

apiRouter.post('/auth/refresh', requireAnyAuth, (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.user) {
    res.status(401).json({ error: 'Sesi tidak ditemukan.' });
    return;
  }
  if (req.user.role === 'student') {
    autoVerifyStudentRequestsWithSync(req.user.id, true);
    enforceExpiredPasswordDeadlinesWithSync(req.user.id, true);
    const stuRow = db
      .prepare('SELECT id FROM students WHERE id = ?')
      .get(req.user.id) as { id: number } | undefined;
    if (!stuRow) {
      res.status(401).json({ error: 'Akun siswa tidak ditemukan.' });
      return;
    }
  }
  const token = signSessionToken(req.user);
  res.json({ token, user: req.user });
});

apiRouter.post('/auth/setup', authSetupLimiter, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(403).json({
    error: 'Pembuatan akun Administrator baru pada halaman login dinonaktifkan. Hubungi Administrator sekolah.',
  });
});

apiRouter.post('/auth/login', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawLoginId =
    typeof req.body?.username === 'string' && req.body.username.trim().length > 0
      ? req.body.username.trim()
      : typeof req.body?.email === 'string'
        ? req.body.email.trim()
        : '';
  const loginId = rawLoginId.toLowerCase();
  const loginLocalPart = (loginId.includes('@') ? loginId.slice(0, loginId.indexOf('@')) : loginId).trim();
  const loginCompact = loginLocalPart.replace(/\s+/g, '');
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!loginId || !password) {
    res.status(400).json({ error: 'Username dan password wajib diisi.' });
    return;
  }

  const rlKey = `${getClientIp(req)}:${loginCompact || loginId}`;
  const verdict = checkRateLimit('staff-login', rlKey, 15, 10 * 60 * 1000);
  if (!verdict.allowed) {
    res.setHeader('Retry-After', String(verdict.retryAfterSec));
    res.status(429).json({
      error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${verdict.retryAfterSec} detik.`,
    });
    return;
  }

  await syncFromSupabaseToLocal({ throttleMs: 5_000 }).catch(() => {});

  const extractLocalUsername = (val: string): string => {
    const clean = val.trim().toLowerCase();
    const atIdx = clean.indexOf('@');
    return (atIdx > 0 ? clean.slice(0, atIdx) : clean).trim();
  };

  const matchesStaffIdentifier = (candidateEmail: string, candidateName: string): boolean => {
    const emailClean = candidateEmail.trim().toLowerCase();
    const emailLocal = extractLocalUsername(emailClean);
    const emailLocalCompact = emailLocal.replace(/\s+/g, '');
    const nameClean = candidateName.trim().toLowerCase();
    const nameCompact = nameClean.replace(/\s+/g, '');
    return (
      emailClean === loginId ||
      emailLocal === loginLocalPart ||
      (loginCompact.length > 0 && emailLocalCompact === loginCompact) ||
      nameClean === loginId ||
      (loginCompact.length > 0 && nameCompact === loginCompact)
    );
  };

  const allLocalUsers = db
    .prepare('SELECT id, name, email, password_hash, role FROM users ORDER BY id ASC')
    .all() as unknown as Array<AuthUser & { password_hash: string }>;

  const localCandidates = allLocalUsers.filter((u) =>
    matchesStaffIdentifier(String(u.email || ''), String(u.name || ''))
  );
  let row =
    localCandidates.find((u) => verifyPassword(password, u.password_hash)) ??
    localCandidates[0];

  // Keep user role/credentials aligned with Supabase `users` if edited directly in Supabase
  if (serverSupabase) {
    try {
      const { data: allSbUsers } = await serverSupabase
        .from('users')
        .select('name, email, password_hash, role, phone')
        .limit(500);

      if (Array.isArray(allSbUsers)) {
        const sbCandidates = allSbUsers.filter((u) =>
          matchesStaffIdentifier(String(u.email || ''), String(u.name || ''))
        );
        const sbUser =
          sbCandidates.find(
            (u) => typeof u.password_hash === 'string' && verifyPassword(password, u.password_hash)
          ) ?? sbCandidates[0] ?? null;

        if (sbUser && typeof sbUser.password_hash === 'string') {
          const sbRole: StaffRole =
            sbUser.role === 'admin' || sbUser.role === 'piket' ? sbUser.role : 'teacher';
          const sbEmailClean = String(sbUser.email || loginLocalPart || loginId).trim().toLowerCase();
          if (!row) {
            const inserted = db
              .prepare(
                'INSERT INTO users (name, email, password_hash, role, phone, synced_to_supabase) VALUES (?, ?, ?, ?, ?, 1)'
              )
              .run(
                String(sbUser.name || sbEmailClean),
                sbEmailClean,
                sbUser.password_hash,
                sbRole,
                String(sbUser.phone || '')
              );
            row = {
              id: Number(inserted.lastInsertRowid),
              name: String(sbUser.name || sbEmailClean),
              email: sbEmailClean,
              password_hash: sbUser.password_hash,
              role: sbRole,
            };
          } else if (row.role !== sbRole || row.password_hash !== sbUser.password_hash) {
            db.prepare('UPDATE users SET role = ?, password_hash = ?, synced_to_supabase = 1 WHERE id = ?').run(
              sbRole,
              sbUser.password_hash,
              row.id
            );
            row = { ...row, role: sbRole, password_hash: sbUser.password_hash };
          }
        }
      }
    } catch {
      // Fall back to local SQLite seamlessly if Supabase is temporarily unreachable
    }
  }

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Username atau password salah.' });
    return;
  }

  resetRateLimit('staff-login', rlKey);

  const user: AuthUser = {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
  };
  const token = signSessionToken(user);
  res.json({ token, user });
});

function timingSafeStringMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeGender(val: unknown): 'L' | 'P' {
  if (typeof val !== 'string') return 'L';
  const upper = val.trim().toUpperCase();
  if (upper === 'P' || upper === 'PEREMPUAN' || upper === 'WANITA' || upper === 'FEMALE' || upper === 'F') {
    return 'P';
  }
  return 'L';
}

function toSeconds(hhmmss: string | null): number | null {
  if (!hhmmss) return null;
  const parts = hhmmss.split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return parts[0] * 3600 + parts[1] * 60 + (Number.isFinite(parts[2]) ? parts[2] : 0);
}

function formatSecondsHHMM(sec: number | null): string | null {
  if (sec === null || !Number.isFinite(sec)) return null;
  const totalMins = Math.round(sec / 60);
  const hh = String(Math.floor(totalMins / 60) % 24).padStart(2, '0');
  const mm = String(totalMins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getRunningPeriodRange(
  period: 'daily' | 'weekly' | 'monthly',
  todayStr: string
): { startDate: string; endDate: string; label: string } {
  if (period === 'daily') {
    return { startDate: todayStr, endDate: todayStr, label: 'Hari Ini' };
  }

  const [y, m, d] = todayStr.split('-').map(Number);
  if (period === 'monthly') {
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    return { startDate, endDate: todayStr, label: 'Bulan Berjalan' };
  }

  // Weekly running period: Monday of current ISO week through today (Asia/Jakarta)
  const utcMidday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dow = utcMidday.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dow === 0 ? 6 : dow - 1;
  utcMidday.setUTCDate(utcMidday.getUTCDate() - diffToMonday);
  const wy = utcMidday.getUTCFullYear();
  const wm = String(utcMidday.getUTCMonth() + 1).padStart(2, '0');
  const wd = String(utcMidday.getUTCDate()).padStart(2, '0');
  return { startDate: `${wy}-${wm}-${wd}`, endDate: todayStr, label: 'Minggu Berjalan' };
}

apiRouter.post('/auth/student-login', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawLoginId =
    typeof req.body?.username === 'string' && req.body.username.trim().length > 0
      ? req.body.username.trim()
      : typeof req.body?.nisn === 'string'
        ? req.body.nisn.trim()
        : '';
  const studentLocalId = (
    rawLoginId.includes('@') ? rawLoginId.slice(0, rawLoginId.indexOf('@')) : rawLoginId
  ).trim();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!rawLoginId || !password) {
    res.status(400).json({ error: 'Username / NISN dan password wajib diisi.' });
    return;
  }

  const rlKey = `${getClientIp(req)}:${studentLocalId.toLowerCase()}`;
  const verdict = checkRateLimit('student-login', rlKey, 15, 10 * 60 * 1000);
  if (!verdict.allowed) {
    res.setHeader('Retry-After', String(verdict.retryAfterSec));
    res.status(429).json({
      error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${verdict.retryAfterSec} detik.`,
    });
    return;
  }

  await syncFromSupabaseToLocal({ throttleMs: 5_000 }).catch(() => {});

  const row = db
    .prepare(
      `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
              s.full_name, s.gender, s.class_id, s.rfid_uid,
              s.password_hash, s.pending_password_hash, s.first_login_at, s.is_active,
              COALESCE(s.deactivated_reason, '') AS deactivated_reason,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       WHERE LOWER(COALESCE(NULLIF(s.username, ''), s.nisn)) = LOWER(?)
          OR LOWER(
               CASE
                 WHEN instr(COALESCE(NULLIF(s.username, ''), s.nisn), '@') > 0
                 THEN substr(COALESCE(NULLIF(s.username, ''), s.nisn), 1, instr(COALESCE(NULLIF(s.username, ''), s.nisn), '@') - 1)
                 ELSE COALESCE(NULLIF(s.username, ''), s.nisn)
               END
             ) = LOWER(?)
          OR s.nisn = ?
       LIMIT 1`
    )
    .get(rawLoginId, studentLocalId, studentLocalId) as
    | {
        id: number;
        nisn: string;
        username: string;
        full_name: string;
        gender: 'L' | 'P';
        class_id: number | null;
        rfid_uid: string | null;
        password_hash: string | null;
        pending_password_hash: string | null;
        first_login_at: string | null;
        is_active: number;
        deactivated_reason: string;
        class_name: string;
      }
    | undefined;

  if (!row) {
    res.status(401).json({ error: 'Username / NISN atau password tidak sesuai.' });
    return;
  }

  // Auto-verify 1x24h pending password / reactivation requests before verifying credentials
  const autoVerified = autoVerifyStudentRequestsWithSync(row.id, true);
  if (autoVerified.verifiedPasswordIds.includes(row.id) || autoVerified.reactivatedIds.includes(row.id)) {
    const refreshed = db
      .prepare(
        `SELECT password_hash, pending_password_hash, first_login_at, is_active,
                COALESCE(deactivated_reason, '') AS deactivated_reason
         FROM students WHERE id = ?`
      )
      .get(row.id) as
      | {
          password_hash: string | null;
          pending_password_hash: string | null;
          first_login_at: string | null;
          is_active: number;
          deactivated_reason: string;
        }
      | undefined;
    if (refreshed) {
      row.password_hash = refreshed.password_hash;
      row.pending_password_hash = refreshed.pending_password_hash;
      row.first_login_at = refreshed.first_login_at;
      row.is_active = refreshed.is_active;
      row.deactivated_reason = refreshed.deactivated_reason;
    }
  }

  // Enforce password change deadline (inactive students can still log in to portal to view status & request reactivation)
  const newlyExpired = enforceExpiredPasswordDeadlinesWithSync(row.id, true);
  if (newlyExpired.length > 0) {
    row.is_active = 0;
    row.deactivated_reason = 'auto_password_expired';
  }

  const passwordValid = row.password_hash
    ? verifyPassword(password, row.password_hash)
    : timingSafeStringMatch(password.trim(), row.nisn);

  if (!passwordValid) {
    if (row.pending_password_hash && verifyPassword(password, row.pending_password_hash)) {
      res.status(403).json({
        error:
          'Password baru Anda masih menunggu verifikasi Admin (atau otomatis terverifikasi dalam 1x24 jam). Silakan login menggunakan password lama terlebih dahulu.',
      });
      return;
    }
    res.status(401).json({ error: 'Username / NISN atau password tidak sesuai.' });
    return;
  }

  resetRateLimit('student-login', rlKey);

  // Record first login timestamp if active and still on default NISN password so countdown starts
  if (row.is_active === 1 && !row.password_hash && !row.pending_password_hash && !row.first_login_at) {
    const firstLoginIso = new Date().toISOString();
    db.prepare(
      'UPDATE students SET first_login_at = ?, synced_to_supabase = 0 WHERE id = ? AND first_login_at IS NULL'
    ).run(firstLoginIso, row.id);
    row.first_login_at = firstLoginIso;
    await Promise.race([
      syncStudentToSupabase(row.id),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]).catch(() => {});
  }

  const user: AuthUser = {
    id: row.id,
    name: row.full_name,
    email: row.nisn,
    role: 'student',
    nisn: row.nisn,
    username: row.username,
    class_id: row.class_id,
    class_name: row.class_name,
    gender: row.gender === 'P' ? 'P' : 'L',
    rfid_uid: row.rfid_uid,
  };
  const token = signSessionToken(user);
  res.json({ token, user });
});

apiRouter.post('/auth/student-demo', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_DEMO_LOGIN !== 'true') {
    res.status(403).json({ error: 'Mode demo dinonaktifkan oleh server.' });
    return;
  }

  type DemoStudentRow = {
    id: number;
    nisn: string;
    full_name: string;
    gender: 'L' | 'P';
    class_id: number | null;
    rfid_uid: string | null;
    class_name: string;
  };

  let row: DemoStudentRow | undefined;

  if (req.body?.rank === 'last') {
    const { date: today } = getJakartaDateTime();
    const { startDate, endDate } = getRunningPeriodRange('monthly', today);
    const periodInfo = countEffectiveSchoolDays(startDate, endDate);
    const effectiveSet = new Set(periodInfo.effectiveDates);

    const allStudents = db
      .prepare(
        `SELECT s.id, s.nisn, s.full_name, s.gender, s.class_id, s.rfid_uid,
                COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.is_active = 1`
      )
      .all() as unknown as DemoStudentRow[];

    const periodLogs = db
      .prepare(
        `SELECT student_id, date, status, check_in_time
         FROM attendance_logs
         WHERE date BETWEEN ? AND ?`
      )
      .all(startDate, endDate) as Array<{
      student_id: number;
      date: string;
      status: string;
      check_in_time: string | null;
    }>;

    const aggMap = new Map<
      number,
      { hadir: number; terlambat: number; totalMasuk: number; checkInSecSum: number; checkInSecCount: number }
    >();
    for (const stu of allStudents) {
      aggMap.set(stu.id, { hadir: 0, terlambat: 0, totalMasuk: 0, checkInSecSum: 0, checkInSecCount: 0 });
    }
    for (const log of periodLogs) {
      if (!effectiveSet.has(log.date)) continue;
      const entry = aggMap.get(log.student_id);
      if (!entry) continue;
      if (log.status === 'hadir') {
        entry.hadir += 1;
        entry.totalMasuk += 1;
      } else if (log.status === 'terlambat') {
        entry.terlambat += 1;
        entry.totalMasuk += 1;
      }
      if (log.status === 'hadir' || log.status === 'terlambat') {
        const sec = toSeconds(log.check_in_time);
        if (sec !== null) {
          entry.checkInSecSum += sec;
          entry.checkInSecCount += 1;
        }
      }
    }

    const ranked = allStudents
      .map((stu) => {
        const agg = aggMap.get(stu.id)!;
        const pct =
          periodInfo.effectiveDays > 0
            ? Math.min(100, Math.round((agg.totalMasuk / periodInfo.effectiveDays) * 100))
            : 0;
        const avgSec = agg.checkInSecCount > 0 ? agg.checkInSecSum / agg.checkInSecCount : 999999;
        return { stu, pct, hadir: agg.hadir, totalMasuk: agg.totalMasuk, terlambat: agg.terlambat, avgSec };
      })
      .sort((a, b) => {
        if (b.pct !== a.pct) return b.pct - a.pct;
        if (b.hadir !== a.hadir) return b.hadir - a.hadir;
        if (b.totalMasuk !== a.totalMasuk) return b.totalMasuk - a.totalMasuk;
        if (a.terlambat !== b.terlambat) return a.terlambat - b.terlambat;
        if (a.avgSec !== b.avgSec) return a.avgSec - b.avgSec;
        return a.stu.full_name.localeCompare(b.stu.full_name, 'id');
      });

    row = ranked.length > 0 ? ranked[ranked.length - 1].stu : undefined;
  } else {
    const requestedGender: 'L' | 'P' = req.body?.gender === 'P' ? 'P' : 'L';
    row = db
      .prepare(
        `SELECT s.id, s.nisn, s.full_name, s.gender, s.class_id, s.rfid_uid,
                COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.gender = ? AND s.is_active = 1
         ORDER BY s.id ASC
         LIMIT 1`
      )
      .get(requestedGender) as DemoStudentRow | undefined;
  }

  if (!row) {
    res.status(404).json({ error: 'Data siswa demo belum tersedia.' });
    return;
  }

  const user: AuthUser = {
    id: row.id,
    name: row.full_name,
    email: row.nisn,
    role: 'student',
    nisn: row.nisn,
    class_id: row.class_id,
    class_name: row.class_name,
    gender: row.gender === 'P' ? 'P' : 'L',
    rfid_uid: row.rfid_uid,
  };
  const token = signSessionToken(user);
  res.json({ token, user });
});

apiRouter.get('/auth/me', requireAnyAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});

// ==========================================
// 1A. STUDENT PORTAL (STRICTLY SCOPED + ETAG 304 + SHARED RANKING CACHE)
// ==========================================
interface CachedRankedStudent {
  student_id: number;
  full_name: string;
  class_name: string;
  gender: 'L' | 'P';
  hadir: number;
  terlambat: number;
  total_masuk: number;
  effective_days: number;
  percentage: number;
  avg_check_in: string | null;
  avgSec: number;
}

const studentRankingCache = new Map<
  string,
  { versionKey: string; expiresAt: number; rankedList: CachedRankedStudent[] }
>();

apiRouter.get('/student/dashboard', requireStudent, async (req: AuthRequest, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const currentStudent = req.user!;
  const rawPeriod = typeof req.query.period === 'string' ? req.query.period : 'monthly';
  const period: 'daily' | 'weekly' | 'monthly' =
    rawPeriod === 'daily' || rawPeriod === 'weekly' ? rawPeriod : 'monthly';
  const returnAllLogs = req.query.all === '1';
  const { page, limit, offset } = parsePagination(req, 10, 50);

  const { date: today, time: serverTime } = getJakartaDateTime();
  const { startDate, endDate, label: periodLabel } = getRunningPeriodRange(period, today);

  // Ultra-lightweight indexed version fingerprint to enable 304 Not Modified (0 bytes) & shared ranking cache
  const attFp = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at), '') AS last_upd
       FROM attendance_logs
       WHERE date >= ? AND date <= ?`
    )
    .get(startDate, endDate) as { cnt: number; last_upd: string };

  const activeStuCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM students WHERE is_active = 1').get() as { cnt: number }
  ).cnt;
  const holidayCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM holidays').get() as { cnt: number }
  ).cnt;
  const settingsFp = db
    .prepare('SELECT school_name, check_in_limit, check_out_start, school_days FROM settings WHERE id = 1')
    .get() as
    | { school_name: string; check_in_limit: string; check_out_start: string; school_days: string }
    | undefined;
  autoVerifyStudentRequestsWithSync(currentStudent.id, true);
  enforceExpiredPasswordDeadlinesWithSync(currentStudent.id, true);

  const pwPendingRow = db
    .prepare(
      `SELECT password_hash, pending_password_hash, pending_password_requested_at,
              first_login_at, is_active, COALESCE(deactivated_reason, '') AS deactivated_reason,
              COALESCE(missed_card_count, 0) AS missed_card_count,
              reactivation_requested_at, COALESCE(reactivation_note, '') AS reactivation_note
       FROM students WHERE id = ?`
    )
    .get(currentStudent.id) as
    | {
        password_hash: string | null;
        pending_password_hash: string | null;
        pending_password_requested_at: string | null;
        first_login_at: string | null;
        is_active: number;
        deactivated_reason: string;
        missed_card_count: number;
        reactivation_requested_at: string | null;
        reactivation_note: string;
      }
    | undefined;

  if (!pwPendingRow) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  // Ensure first_login_at is populated if active student is on default password
  if (
    pwPendingRow.is_active === 1 &&
    !pwPendingRow.password_hash &&
    !pwPendingRow.pending_password_hash &&
    !pwPendingRow.first_login_at
  ) {
    const firstIso = new Date().toISOString();
    db.prepare(
      'UPDATE students SET first_login_at = ?, synced_to_supabase = 0 WHERE id = ? AND first_login_at IS NULL'
    ).run(firstIso, currentStudent.id);
    pwPendingRow.first_login_at = firstIso;
    void syncStudentToSupabase(currentStudent.id);
  }

  const annFp = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at), '') AS last_upd
       FROM announcements
       WHERE is_active = 1`
    )
    .get() as { cnt: number; last_upd: string };

  const rankingVersionKey = [
    today,
    period,
    attFp.cnt,
    attFp.last_upd,
    activeStuCount,
    holidayCount,
    settingsFp?.school_days || '',
  ].join('|');

  const etagInput = [
    rankingVersionKey,
    currentStudent.id,
    returnAllLogs ? 'all' : `${page}:${limit}`,
    settingsFp?.school_name || '',
    settingsFp?.check_in_limit || '',
    settingsFp?.check_out_start || '',
    pwPendingRow.is_active,
    pwPendingRow.deactivated_reason || '',
    pwPendingRow.reactivation_requested_at || '',
    pwPendingRow.reactivation_note || '',
    pwPendingRow.password_hash ? '1' : '0',
    pwPendingRow.pending_password_hash ? '1' : '0',
    pwPendingRow.pending_password_requested_at || '',
    pwPendingRow.first_login_at || '',
    Number(pwPendingRow.missed_card_count ?? 0),
    annFp.cnt,
    annFp.last_upd,
  ].join('|');

  const etag = `W/"${crypto.createHash('sha1').update(etagInput).digest('hex').slice(0, 20)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('Vary', 'Authorization');

  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
    res.status(304).end();
    return;
  }

  const todayStatus = getDayStatus(today);
  const periodInfo = countEffectiveSchoolDays(startDate, endDate);
  const effectiveSet = new Set(periodInfo.effectiveDates);

  // Personal logs within running period (specific displayed columns only; capped at max 31 recent rows)
  const myPeriodLogs = db
    .prepare(
      `SELECT id, date, check_in_time, check_out_time, status, notes
       FROM attendance_logs
       WHERE student_id = ? AND date >= ? AND date <= ?
       ORDER BY date DESC
       LIMIT 31`
    )
    .all(currentStudent.id, startDate, endDate) as Array<{
    id: number;
    date: string;
    check_in_time: string | null;
    check_out_time: string | null;
    status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
    notes: string;
  }>;

  const checkInLimit = settingsFp?.check_in_limit || '07:15';
  const enrichedPeriodLogs = myPeriodLogs.map((l) => withLateInfo(l, checkInLimit));
  const logByDate = new Map(enrichedPeriodLogs.map((l) => [l.date, l]));
  // Reuse today's log directly from enrichedPeriodLogs (today is always inside [startDate, endDate])
  const todayLog = logByDate.get(today) ?? null;

  let myHadir = 0;
  let myTerlambat = 0;
  let myIzin = 0;
  let mySakit = 0;
  let myAlpa = 0;
  let myRecordedEffective = 0;

  for (const l of myPeriodLogs) {
    if (!effectiveSet.has(l.date)) continue;
    myRecordedEffective++;
    if (l.status === 'hadir') myHadir++;
    else if (l.status === 'terlambat') myTerlambat++;
    else if (l.status === 'izin') myIzin++;
    else if (l.status === 'sakit') mySakit++;
    else if (l.status === 'alpa') myAlpa++;
  }

  const myTotalMasuk = myHadir + myTerlambat;
  const myBelumAbsen = Math.max(0, periodInfo.effectiveDays - myRecordedEffective);
  const myPercentage =
    periodInfo.effectiveDays > 0 ? Math.round((myTotalMasuk / periodInfo.effectiveDays) * 100) : 0;

  // Build compact day-by-day status timeline for the active running period
  const timeline: Array<{
    date: string;
    isHoliday: boolean;
    holidayReason: string;
    status: string | null;
    check_in_time: string | null;
    check_out_time: string | null;
  }> = [];

  const cursor = new Date(`${startDate}T12:00:00Z`);
  const endObj = new Date(`${endDate}T12:00:00Z`);
  let guard = 0;
  while (cursor <= endObj && guard < 35) {
    guard++;
    const y = cursor.getUTCFullYear();
    const m = String(cursor.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cursor.getUTCDate()).padStart(2, '0');
    const dateKey = `${y}-${m}-${d}`;
    const dStatus = getDayStatus(dateKey);
    const log = logByDate.get(dateKey);
    timeline.push({
      date: dateKey,
      isHoliday: dStatus.isHoliday,
      holidayReason: dStatus.reason,
      status: log?.status ?? null,
      check_in_time: log?.check_in_time ?? null,
      check_out_time: log?.check_out_time ?? null,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // Return all running-period logs (<= 31 rows) when all=1 so client paginates in localStorage with 0 extra requests
  const totalMyLogs = enrichedPeriodLogs.length;
  const responseLogs = returnAllLogs
    ? enrichedPeriodLogs
    : enrichedPeriodLogs.slice(offset, offset + limit);

  // Shared server-side ranking cache so hundreds of concurrent students share 1 DB aggregation
  const rankingCacheKey = `${period}:${startDate}:${endDate}`;
  const cachedRanking = studentRankingCache.get(rankingCacheKey);
  let rankedList: CachedRankedStudent[];

  if (cachedRanking && cachedRanking.versionKey === rankingVersionKey && Date.now() < cachedRanking.expiresAt) {
    rankedList = cachedRanking.rankedList;
  } else {
    const allStudents = db
      .prepare(
        `SELECT s.id, s.full_name, s.gender, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.is_active = 1`
      )
      .all() as Array<{ id: number; full_name: string; gender: 'L' | 'P'; class_name: string }>;

    const periodAllLogs =
      periodInfo.effectiveDates.length > 0
        ? (db
            .prepare(
              `SELECT student_id, date, status, check_in_time
               FROM attendance_logs
               WHERE date >= ? AND date <= ?`
            )
            .all(startDate, endDate) as Array<{
            student_id: number;
            date: string;
            status: string;
            check_in_time: string | null;
          }>)
        : [];

    const aggMap = new Map<
      number,
      { hadir: number; terlambat: number; checkInSumSec: number; checkInCount: number }
    >();

    for (const l of periodAllLogs) {
      if (!effectiveSet.has(l.date)) continue;
      let bucket = aggMap.get(l.student_id);
      if (!bucket) {
        bucket = { hadir: 0, terlambat: 0, checkInSumSec: 0, checkInCount: 0 };
        aggMap.set(l.student_id, bucket);
      }
      if (l.status === 'hadir') bucket.hadir++;
      else if (l.status === 'terlambat') bucket.terlambat++;

      if (l.status === 'hadir' || l.status === 'terlambat') {
        const sec = toSeconds(l.check_in_time);
        if (sec !== null) {
          bucket.checkInSumSec += sec;
          bucket.checkInCount++;
        }
      }
    }

    rankedList = allStudents
      .map((s) => {
        const b = aggMap.get(s.id);
        const hadir = b?.hadir ?? 0;
        const terlambat = b?.terlambat ?? 0;
        const totalMasuk = hadir + terlambat;
        const percentage =
          periodInfo.effectiveDays > 0 ? Math.round((totalMasuk / periodInfo.effectiveDays) * 100) : 0;
        const avgSec = b && b.checkInCount > 0 ? b.checkInSumSec / b.checkInCount : null;
        return {
          student_id: s.id,
          full_name: s.full_name,
          class_name: s.class_name,
          gender: s.gender === 'P' ? ('P' as const) : ('L' as const),
          hadir,
          terlambat,
          total_masuk: totalMasuk,
          effective_days: periodInfo.effectiveDays,
          percentage,
          avg_check_in: formatSecondsHHMM(avgSec),
          avgSec: avgSec ?? Number.POSITIVE_INFINITY,
        };
      })
      .sort((a, b) => {
        if (b.percentage !== a.percentage) return b.percentage - a.percentage;
        if (b.hadir !== a.hadir) return b.hadir - a.hadir;
        if (b.total_masuk !== a.total_masuk) return b.total_masuk - a.total_masuk;
        if (a.terlambat !== b.terlambat) return a.terlambat - b.terlambat;
        if (a.avgSec !== b.avgSec) return a.avgSec - b.avgSec;
        return a.full_name.localeCompare(b.full_name, 'id');
      });

    studentRankingCache.set(rankingCacheKey, {
      versionKey: rankingVersionKey,
      expiresAt: Date.now() + 60_000,
      rankedList,
    });
  }

  const firstAttendanceRow = db
    .prepare('SELECT MIN(date) AS first_date FROM attendance_logs')
    .get() as { first_date: string | null } | undefined;
  const firstAttendanceDate = firstAttendanceRow?.first_date ?? null;
  const rankingMinDays = 7;
  const elapsedRankingDays = firstAttendanceDate
    ? Math.max(
        0,
        Math.floor(
          (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${firstAttendanceDate}T00:00:00Z`)) / 86_400_000
        )
      )
    : 0;
  const rankingAvailable = Boolean(firstAttendanceDate) && elapsedRankingDays >= rankingMinDays;
  const rankingRemainingDays = firstAttendanceDate
    ? Math.max(0, rankingMinDays - elapsedRankingDays)
    : rankingMinDays;
  const rankingUnlockDate = firstAttendanceDate
    ? new Date(Date.parse(`${firstAttendanceDate}T00:00:00Z`) + rankingMinDays * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : null;

  const topTen = rankingAvailable
    ? rankedList.slice(0, 10).map((item, idx) => ({
        rank: idx + 1,
        full_name: item.full_name,
        class_name: item.class_name,
        gender: item.gender,
        hadir: item.hadir,
        terlambat: item.terlambat,
        total_masuk: item.total_masuk,
        effective_days: item.effective_days,
        percentage: item.percentage,
        avg_check_in: item.avg_check_in,
        isCurrentStudent: item.student_id === currentStudent.id,
      }))
    : [];

  const myRankIndex = rankedList.findIndex((item) => item.student_id === currentStudent.id);
  const myRankedItem = myRankIndex >= 0 ? rankedList[myRankIndex] : null;
  const myRankNumber = myRankIndex >= 0 ? myRankIndex + 1 : rankedList.length;

  res.json({
    schoolName: settingsFp?.school_name || 'SMAN 1 Lumbung',
    checkInLimit: settingsFp?.check_in_limit || '07:15',
    checkOutStart: settingsFp?.check_out_start || '14:00',
    serverDate: today,
    serverTime,
    todayStatus,
    student: {
      id: currentStudent.id,
      nisn: currentStudent.nisn || '',
      full_name: currentStudent.name,
      class_name: currentStudent.class_name || 'Belum Ada Kelas',
      gender: currentStudent.gender || 'L',
      rfid_uid: currentStudent.rfid_uid ?? null,
      is_active: pwPendingRow.is_active === 1,
      deactivated_reason: pwPendingRow.is_active === 1 ? '' : pwPendingRow.deactivated_reason || '',
      deactivated_reason_label:
        pwPendingRow.is_active === 1
          ? ''
          : formatDeactivatedReasonLabelServer(pwPendingRow.deactivated_reason || ''),
      reactivation_requested_at:
        pwPendingRow.is_active === 1 ? null : pwPendingRow.reactivation_requested_at ?? null,
      reactivation_note:
        pwPendingRow.is_active === 1 ? '' : pwPendingRow.reactivation_note || '',
      reactivation_auto_verify_at:
        pwPendingRow.is_active === 1
          ? null
          : computeAutoVerifyIso(pwPendingRow.reactivation_requested_at),
      missed_card_count: Number(pwPendingRow.missed_card_count ?? 0),
      pending_password_change: Boolean(pwPendingRow.pending_password_hash),
      pending_password_requested_at: pwPendingRow.pending_password_requested_at ?? null,
      pending_password_auto_verify_at: pwPendingRow.pending_password_hash
        ? computeAutoVerifyIso(pwPendingRow.pending_password_requested_at)
        : null,
      password_change_required: !pwPendingRow.password_hash && !pwPendingRow.pending_password_hash,
      first_login_at: pwPendingRow.first_login_at ?? null,
      password_change_deadline_at:
        pwPendingRow.is_active === 1 &&
        !pwPendingRow.password_hash &&
        !pwPendingRow.pending_password_hash &&
        pwPendingRow.first_login_at &&
        getStudentPasswordDeadlineMs() > 0
          ? new Date(Date.parse(pwPendingRow.first_login_at) + getStudentPasswordDeadlineMs()).toISOString()
          : null,
      password_change_total_ms: getStudentPasswordDeadlineMs(),
      password_change_deadline_hours: getStudentPasswordDeadlineHours(),
    },
    period: {
      type: period,
      label: periodLabel,
      startDate,
      endDate,
      effectiveDays: periodInfo.effectiveDays,
      holidayDays: periodInfo.holidayDays,
    },
    todayLog: todayLog ?? null,
    summary: {
      effective_days: periodInfo.effectiveDays,
      hadir: myHadir,
      terlambat: myTerlambat,
      izin: myIzin,
      sakit: mySakit,
      alpa: myAlpa,
      belum_absen: myBelumAbsen,
      total_masuk: myTotalMasuk,
      percentage: myPercentage,
    },
    timeline,
    logs: responseLogs,
    pagination: buildPaginationMeta(page, returnAllLogs ? Math.max(1, totalMyLogs) : limit, totalMyLogs),
    ranking: {
      available: rankingAvailable,
      minDays: rankingMinDays,
      elapsedDays: elapsedRankingDays,
      remainingDays: rankingRemainingDays,
      firstAttendanceDate,
      unlockDate: rankingUnlockDate,
      totalStudents: rankedList.length,
      myRank: {
        rank: rankingAvailable ? myRankNumber : 0,
        inTopTen: rankingAvailable && myRankNumber <= 10,
        hadir: myRankedItem?.hadir ?? myHadir,
        terlambat: myRankedItem?.terlambat ?? myTerlambat,
        total_masuk: myRankedItem?.total_masuk ?? myTotalMasuk,
        effective_days: periodInfo.effectiveDays,
        percentage: myRankedItem?.percentage ?? myPercentage,
        avg_check_in: myRankedItem?.avg_check_in ?? null,
      },
      topTen,
    },
    announcements: db
      .prepare(
        `SELECT id, title, content, category, created_by_name, created_at, updated_at
         FROM announcements
         WHERE is_active = 1
         ORDER BY updated_at DESC, id DESC
         LIMIT 10`
      )
      .all(),
  });
});

function validateStrongStudentPassword(password: string): string | null {
  if (password.length < 8) {
    return 'Password baru minimal 8 karakter.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password baru wajib mengandung minimal 1 huruf besar (A–Z).';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password baru wajib mengandung minimal 1 angka (0–9).';
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return 'Password baru wajib mengandung minimal 1 simbol (contoh: ! @ # $ % & *).';
  }
  return null;
}

apiRouter.put('/student/password', requireStudent, studentPasswordLimiter, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const currentStudent = req.user!;
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: 'Password saat ini dan password baru wajib diisi.' });
    return;
  }

  const strengthError = validateStrongStudentPassword(newPassword);
  if (strengthError) {
    res.status(400).json({ error: strengthError });
    return;
  }

  if (newPassword === currentPassword) {
    res.status(400).json({ error: 'Password baru harus berbeda dari password saat ini.' });
    return;
  }

  autoVerifyStudentRequestsWithSync(currentStudent.id, true);
  enforceExpiredPasswordDeadlinesWithSync(currentStudent.id, true);

  const row = db
    .prepare('SELECT id, nisn, password_hash, is_active, deactivated_reason FROM students WHERE id = ?')
    .get(currentStudent.id) as
    | { id: number; nisn: string; password_hash: string | null; is_active: number; deactivated_reason: string }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  const valid = row.password_hash
    ? verifyPassword(currentPassword, row.password_hash)
    : timingSafeStringMatch(currentPassword.trim(), row.nisn);

  if (!valid) {
    res.status(401).json({ error: 'Password saat ini tidak sesuai.' });
    return;
  }

  const requestedAt = new Date().toISOString();
  const autoVerifyAt = computeAutoVerifyIso(requestedAt);

  // Store ONLY as hashed pending password until Admin verifies (or auto-verifies after 1x24 jam)
  db.prepare(
    'UPDATE students SET pending_password_hash = ?, pending_password_requested_at = ?, synced_to_supabase = 0 WHERE id = ?'
  ).run(hashPassword(newPassword), requestedAt, row.id);

  await syncStudentToSupabase(row.id).catch(() => {});

  res.json({
    pending: true,
    requestedAt,
    autoVerifyAt,
    message:
      'Permintaan ganti password terkirim. Menunggu verifikasi Admin, atau akan otomatis terverifikasi dalam 1x24 jam.',
  });
});

apiRouter.post('/student/reactivation-request', requireStudent, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const currentStudent = req.user!;
  autoVerifyStudentRequestsWithSync(currentStudent.id, true);
  enforceExpiredPasswordDeadlinesWithSync(currentStudent.id, true);

  const row = db
    .prepare(
      `SELECT id, is_active, reactivation_requested_at, COALESCE(reactivation_note, '') AS reactivation_note
       FROM students WHERE id = ?`
    )
    .get(currentStudent.id) as
    | { id: number; is_active: number; reactivation_requested_at: string | null; reactivation_note: string }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  if (row.is_active === 1) {
    res.status(400).json({ error: 'Akun Anda sudah berstatus Aktif.' });
    return;
  }

  if (row.reactivation_requested_at) {
    res.json({
      requested: true,
      requestedAt: row.reactivation_requested_at,
      autoVerifyAt: computeAutoVerifyIso(row.reactivation_requested_at),
      note: row.reactivation_note,
      message:
        'Pengajuan pengaktifan akun Anda sudah tercatat. Menunggu verifikasi Admin atau otomatis aktif dalam 1x24 jam.',
    });
    return;
  }

  const cleanNote =
    typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 240) : '';
  const requestedAt = new Date().toISOString();
  const autoVerifyAt = computeAutoVerifyIso(requestedAt);

  db.prepare(
    `UPDATE students
     SET reactivation_requested_at = ?, reactivation_note = ?, synced_to_supabase = 0
     WHERE id = ? AND is_active = 0`
  ).run(requestedAt, cleanNote, row.id);

  await syncStudentToSupabase(row.id).catch(() => {});

  res.json({
    requested: true,
    requestedAt,
    autoVerifyAt,
    note: cleanNote,
    message:
      'Pengajuan pengaktifan akun berhasil dikirim. Menunggu verifikasi Admin, atau akan otomatis terverifikasi dan aktif dalam 1x24 jam.',
  });
});

// ==========================================
// 1B. KIOSK STATUS & ABSENT LIST (ADMIN & GURU PIKET ONLY)
// ==========================================
apiRouter.get('/kiosk/status', requireAuth, requireRoles('admin', 'piket'), async (_req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const { date, time } = getJakartaDateTime();
  const settings = db
    .prepare('SELECT school_name, check_in_limit, check_out_start FROM settings WHERE id = 1')
    .get() as { school_name: string; check_in_limit: string; check_out_start: string };
  const dayStatus = getDayStatus(date);

  const totalStudents = (
    db.prepare('SELECT COUNT(*) AS count FROM students WHERE is_active = 1').get() as { count: number }
  ).count;

  const attendanceCounts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN a.status IN ('hadir', 'terlambat') THEN 1 ELSE 0 END) AS checked_in_count,
         SUM(CASE WHEN a.status IN ('izin', 'sakit') THEN 1 ELSE 0 END) AS izin_sakit_count,
         COUNT(DISTINCT a.student_id) AS recorded_count
       FROM attendance_logs a
       JOIN students s ON s.id = a.student_id
       WHERE a.date = ? AND s.is_active = 1`
    )
    .get(date) as {
    checked_in_count: number | null;
    izin_sakit_count: number | null;
    recorded_count: number | null;
  };

  const checkedInCount = Number(attendanceCounts?.checked_in_count || 0);
  const izinSakitCount = Number(attendanceCounts?.izin_sakit_count || 0);
  const recordedCount = Number(attendanceCounts?.recorded_count || 0);
  const belumAbsen = Math.max(0, totalStudents - recordedCount);

  // Strictly latest 15 tap history entries for Kiosk display
  const rawRecentTaps = db
    .prepare(
      `SELECT id, student_name, class_name, action, status, attendance_status, message, tap_time
       FROM tap_events
       WHERE tap_date = ?
       ORDER BY id DESC
       LIMIT 15`
    )
    .all(date) as Array<{
    id: number;
    student_name: string;
    class_name: string;
    action: string;
    status: string;
    attendance_status: string;
    message: string;
    tap_time: string;
  }>;

  const kioskCheckInLimit = settings?.check_in_limit || '07:15';
  const recentTaps = rawRecentTaps.map((ev) => {
    const lateInfo =
      ev.action === 'check_in' && ev.attendance_status === 'terlambat'
        ? computeLateDetail(ev.tap_time, kioskCheckInLimit)
        : null;
    return {
      ...ev,
      late_minutes: lateInfo?.lateMinutes ?? null,
      late_detail: lateInfo?.lateDetail ?? null,
      message:
        lateInfo && !ev.message.includes(lateInfo.lateDetail) && !ev.message.includes('(')
          ? `${ev.message} (${lateInfo.lateDetail})`
          : ev.message,
    };
  });

  res.json({
    schoolName: settings?.school_name || 'SMAN 1 Lumbung',
    serverDate: date,
    serverTime: time,
    checkInLimit: settings?.check_in_limit || '07:15',
    checkOutStart: settings?.check_out_start || '14:00',
    dayStatus,
    summary: {
      totalStudents,
      checkedInCount,
      izinSakitCount,
      recordedCount,
      belumAbsen,
    },
    recentTaps,
  });
});

apiRouter.get('/kiosk/absent', requireAuth, requireRoles('admin', 'piket'), async (req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const { date } = getJakartaDateTime();
  const classIdParam = typeof req.query.class_id === 'string' ? req.query.class_id.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 10, 50);

  let whereClause = 'WHERE s.is_active = 1 AND a.id IS NULL';
  const params: Array<string | number> = [date];

  if (classIdParam && /^\d+$/.test(classIdParam)) {
    whereClause += ' AND s.class_id = ?';
    params.push(Number(classIdParam));
  }

  if (search) {
    whereClause += ' AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ? OR LOWER(COALESCE(c.class_name, \'\')) LIKE ?)';
    const pat = `%${search}%`;
    params.push(pat, pat, pat);
  }

  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
         ${whereClause}`
      )
      .get(...params) as { count: number }
  ).count;

  const students = db
    .prepare(
      `SELECT s.id, s.nisn, s.full_name, s.class_id, s.rfid_uid,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              c.homeroom_teacher_id,
              u.name AS homeroom_teacher_name,
              COALESCE(u.phone, '') AS homeroom_teacher_phone
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN users u ON u.id = c.homeroom_teacher_id
       LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
       ${whereClause}
       ORDER BY COALESCE(c.class_name, 'ZZZ') ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  // Full unpaginated list grouped by class so WhatsApp Wali Kelas message always includes ALL absent students in that class
  const allAbsentForHomeroom = db
    .prepare(
      `SELECT s.id, s.nisn, s.full_name, s.class_id,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              c.homeroom_teacher_id,
              u.name AS homeroom_teacher_name,
              COALESCE(u.phone, '') AS homeroom_teacher_phone
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN users u ON u.id = c.homeroom_teacher_id
       LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
       WHERE s.is_active = 1 AND a.id IS NULL
       ORDER BY COALESCE(c.class_name, 'ZZZ') ASC, s.full_name ASC`
    )
    .all(date) as Array<{
    id: number;
    nisn: string;
    full_name: string;
    class_id: number | null;
    class_name: string;
    homeroom_teacher_id: number | null;
    homeroom_teacher_name: string | null;
    homeroom_teacher_phone: string;
  }>;

  const groupMap = new Map<
    string,
    {
      class_id: number | null;
      class_name: string;
      homeroom_teacher_id: number | null;
      homeroom_teacher_name: string | null;
      homeroom_teacher_phone: string;
      absent_count: number;
      students: Array<{ id: number; nisn: string; full_name: string }>;
    }
  >();

  for (const row of allAbsentForHomeroom) {
    const key = row.class_id !== null ? String(row.class_id) : 'unassigned';
    let group = groupMap.get(key);
    if (!group) {
      group = {
        class_id: row.class_id,
        class_name: row.class_name,
        homeroom_teacher_id: row.homeroom_teacher_id,
        homeroom_teacher_name: row.homeroom_teacher_name,
        homeroom_teacher_phone: row.homeroom_teacher_phone || '',
        absent_count: 0,
        students: [],
      };
      groupMap.set(key, group);
    }
    group.absent_count += 1;
    group.students.push({
      id: row.id,
      nisn: row.nisn,
      full_name: row.full_name,
    });
  }

  const classes = db.prepare('SELECT id, class_name FROM classes ORDER BY class_name ASC').all();

  res.json({
    date,
    students,
    pagination: buildPaginationMeta(page, limit, total),
    totalAbsentAll: allAbsentForHomeroom.length,
    homeroomGroups: Array.from(groupMap.values()),
    classes,
  });
});

// ==========================================
// 2. DASHBOARD & LIVE MONITORING (PAGINATED)
// ==========================================
apiRouter.get('/dashboard', requireAuth, async (req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const { date, time } = getJakartaDateTime();
  const dayStatus = getDayStatus(date);
  const { page: logsPage, limit: logsLimit, offset: logsOffset } = parsePagination(
    req,
    10,
    50,
    'logsPage',
    'logsLimit'
  );

  const totalStudents = (
    db.prepare('SELECT COUNT(*) AS count FROM students WHERE is_active = 1').get() as { count: number }
  ).count;
  const totalClasses = (db.prepare('SELECT COUNT(*) AS count FROM classes').get() as { count: number }).count;

  const statusCounts = db
    .prepare(
      `SELECT status, COUNT(*) AS count
       FROM attendance_logs
       WHERE date = ?
       GROUP BY status`
    )
    .all(date) as Array<{ status: string; count: number }>;

  const countsMap: Record<string, number> = {
    hadir: 0,
    terlambat: 0,
    izin: 0,
    sakit: 0,
    alpa: 0,
  };

  for (const row of statusCounts) {
    countsMap[row.status] = row.count;
  }

  const checkedInCount =
    countsMap.hadir + countsMap.terlambat + countsMap.izin + countsMap.sakit + countsMap.alpa;
  const belumAbsen = Math.max(0, totalStudents - checkedInCount);

  const settings = db
    .prepare('SELECT school_name, check_in_limit, check_out_start FROM settings WHERE id = 1')
    .get() as { school_name: string; check_in_limit: string; check_out_start: string } | undefined;
  const checkInLimit = settings?.check_in_limit || '07:15';

  const rawLiveFeed = db
    .prepare(
      `SELECT id, rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time
       FROM tap_events
       WHERE tap_date = ?
       ORDER BY id DESC
       LIMIT 15`
    )
    .all(date) as Array<{
    id: number;
    rfid_uid: string;
    student_id: number | null;
    student_name: string;
    class_name: string;
    action: string;
    status: string;
    attendance_status: string;
    message: string;
    tap_time: string;
  }>;

  const liveFeed = rawLiveFeed.map((ev) => {
    const lateInfo =
      ev.action === 'check_in' && ev.attendance_status === 'terlambat'
        ? computeLateDetail(ev.tap_time, checkInLimit)
        : null;
    return {
      ...ev,
      late_minutes: lateInfo?.lateMinutes ?? null,
      late_detail: lateInfo?.lateDetail ?? null,
      message:
        lateInfo && !ev.message.includes(lateInfo.lateDetail) && !ev.message.includes('(')
          ? `${ev.message} (${lateInfo.lateDetail})`
          : ev.message,
    };
  });

  const todayLogsTotal = (
    db.prepare('SELECT COUNT(*) AS count FROM attendance_logs WHERE date = ?').get(date) as { count: number }
  ).count;

  const rawTodayLogs = db
    .prepare(
      `SELECT a.id, a.student_id, s.nisn, s.full_name, COALESCE(c.class_name, '-') AS class_name,
              a.date, a.check_in_time, a.check_out_time, a.status, a.notes
       FROM attendance_logs a
       JOIN students s ON s.id = a.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       WHERE a.date = ?
       ORDER BY a.updated_at DESC, a.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(date, logsLimit, logsOffset) as Array<Record<string, unknown>>;

  const todayLogs = rawTodayLogs.map((row) => withLateInfo(row, checkInLimit));

  // Lean 3-card sample for the simulator so Dashboard never has to fetch the full /api/students table
  const quickTestCards = db
    .prepare(
      `SELECT id, full_name, rfid_uid
       FROM students
       WHERE rfid_uid IS NOT NULL AND rfid_uid != ''
       ORDER BY id ASC
       LIMIT 3`
    )
    .all();

  res.json({
    today: date,
    serverTime: time,
    dayStatus,
    kpis: {
      totalStudents,
      totalClasses,
      hadirHariIni: countsMap.hadir + countsMap.terlambat,
      tepatWaktu: countsMap.hadir,
      terlambat: countsMap.terlambat,
      izinSakit: countsMap.izin + countsMap.sakit,
      alpa: countsMap.alpa,
      belumAbsen,
    },
    liveFeed,
    todayLogs,
    todayLogsPagination: buildPaginationMeta(logsPage, logsLimit, todayLogsTotal),
    quickTestCards,
    settings,
  });
});

// ==========================================
// 3. DATA KELAS (PAGINATED + LIGHTWEIGHT OPTIONS)
// ==========================================
apiRouter.get('/classes/options', requireAuth, async (_req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const classes = db
    .prepare('SELECT id, class_name FROM classes ORDER BY class_name ASC')
    .all();
  res.json({ classes });
});

apiRouter.get('/classes', requireAuth, async (req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 10, 100);

  let whereClause = 'WHERE 1=1';
  const params: Array<string | number> = [];
  if (search) {
    whereClause += ' AND (LOWER(c.class_name) LIKE ? OR LOWER(COALESCE(u.name, \'\')) LIKE ?)';
    const pat = `%${search}%`;
    params.push(pat, pat);
  }

  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM classes c
         LEFT JOIN users u ON u.id = c.homeroom_teacher_id
         ${whereClause}`
      )
      .get(...params) as { count: number }
  ).count;

  const rows = db
    .prepare(
      `SELECT c.id, c.class_name, c.homeroom_teacher_id,
              u.name AS homeroom_teacher_name,
              COALESCE(u.phone, '') AS homeroom_teacher_phone,
              COUNT(s.id) AS student_count
       FROM classes c
       LEFT JOIN users u ON u.id = c.homeroom_teacher_id
       LEFT JOIN students s ON s.class_id = c.id
       ${whereClause}
       GROUP BY c.id
       ORDER BY c.class_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const includeTeachers = req.query.includeTeachers !== 'false';
  const teachers = includeTeachers
    ? db
        .prepare("SELECT id, name, role, COALESCE(phone, '') AS phone FROM users WHERE role IN ('teacher', 'piket', 'admin') ORDER BY name ASC")
        .all()
    : [];

  res.json({
    classes: rows,
    teachers,
    pagination: buildPaginationMeta(page, limit, total),
  });
});

apiRouter.post('/classes', requireAuth, requireAdmin, async (req, res) => {
  const className = typeof req.body?.class_name === 'string' ? req.body.class_name.trim() : '';
  const teacherId = req.body?.homeroom_teacher_id ? Number(req.body.homeroom_teacher_id) : null;

  if (!className) {
    res.status(400).json({ error: 'Nama kelas wajib diisi.' });
    return;
  }

  try {
    const result = db
      .prepare('INSERT INTO classes (class_name, homeroom_teacher_id, synced_to_supabase) VALUES (?, ?, 0)')
      .run(className, teacherId);
    const newId = Number(result.lastInsertRowid);
    await syncClassToSupabase(newId).catch(() => {});
    res.status(201).json({ id: newId, class_name: className, homeroom_teacher_id: teacherId });
  } catch {
    res.status(409).json({ error: 'Nama kelas sudah ada.' });
  }
});

apiRouter.put('/classes/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const className = typeof req.body?.class_name === 'string' ? req.body.class_name.trim() : '';
  const teacherId = req.body?.homeroom_teacher_id ? Number(req.body.homeroom_teacher_id) : null;

  if (!id || !className) {
    res.status(400).json({ error: 'Data kelas tidak valid.' });
    return;
  }

  const prev = db.prepare('SELECT class_name FROM classes WHERE id = ?').get(id) as
    | { class_name: string }
    | undefined;

  try {
    db.prepare('UPDATE classes SET class_name = ?, homeroom_teacher_id = ?, synced_to_supabase = 0 WHERE id = ?').run(
      className,
      teacherId,
      id
    );
    await syncClassToSupabase(id, prev?.class_name).catch(() => {});
    res.json({ id, class_name: className, homeroom_teacher_id: teacherId });
  } catch {
    res.status(409).json({ error: 'Nama kelas sudah digunakan.' });
  }
});

apiRouter.delete('/classes/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const prev = db.prepare('SELECT class_name FROM classes WHERE id = ?').get(id) as
    | { class_name: string }
    | undefined;
  db.prepare('DELETE FROM classes WHERE id = ?').run(id);
  if (prev?.class_name) {
    await deleteClassFromSupabase(prev.class_name).catch(() => {});
  }
  res.json({ deleted: true });
});

// ============================================================================
// Pengaturan Supabase (Khusus Administrator)
// ============================================================================
const supabaseAdminActionLimiter = createRateLimitMiddleware({
  namespace: 'supabase-admin-action',
  maxAttempts: 20,
  windowMs: 10 * 60 * 1000,
  message: 'Terlalu banyak permintaan operasi database Supabase. Coba beberapa saat lagi.',
  keyFn: (req) => `${getClientIp(req)}:${(req as AuthRequest).user?.id ?? 'anon'}`,
});

apiRouter.get('/supabase/status', requireAuth, requireAdmin, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const status = await getSupabaseDetailedStatus();
    res.json(status);
  } catch {
    res.status(500).json({ error: 'Gagal memeriksa status koneksi Supabase.' });
  }
});

apiRouter.get('/supabase/schema', requireAuth, requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sql = getSupabaseSchemaSql();
  res.json({
    filename: 'schema.sql',
    sql,
    tables: ['users', 'kelas', 'siswa', 'absensi', 'pengumuman', 'hari_libur', 'pengaturan'],
  });
});

apiRouter.post(
  '/supabase/create-tables',
  requireAuth,
  requireAdmin,
  supabaseAdminActionLimiter,
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const connectionString =
      typeof req.body?.connection_string === 'string' ? req.body.connection_string : '';

    const result = await executeSupabaseSchemaDDL(connectionString);
    if (!result.ok) {
      const isValidationError =
        result.error === 'INVALID_URI' ||
        result.message.includes('wajib') ||
        result.message.includes('Format') ||
        result.message.includes('Protokol') ||
        result.message.includes('hanya host resmi') ||
        result.message.includes('Port PostgreSQL');
      res.status(isValidationError ? 400 : 502).json({
        ok: false,
        error: result.message,
        code: result.error,
      });
      return;
    }

    const updatedStatus = await getSupabaseDetailedStatus();
    res.json({
      ok: true,
      message: result.message,
      created_tables: result.createdTables,
      status: updatedStatus,
    });
  }
);

apiRouter.post(
  '/supabase/sync-updates',
  requireAuth,
  requireAdmin,
  supabaseAdminActionLimiter,
  async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    await pushPendingLocalChangesToSupabase().catch(() => {});
    const pullSummary = await syncFromSupabaseToLocal({ force: true }).catch(() => null);
    const summary = await migrateInitialDataToSupabase({
      includeUsers: true,
      includeClasses: true,
      includeStudents: true,
      includeAnnouncements: true,
      includeAttendance: true,
      includeHolidays: true,
      includeSettings: true,
    });

    if (summary.schemaPending) {
      res.status(409).json({
        ok: false,
        schema_pending: true,
        error: summary.message,
        migrated: summary.migrated,
      });
      return;
    }

    const updatedStatus = await getSupabaseDetailedStatus();
    const pulledCount = pullSummary
      ? pullSummary.pulled.users +
        pullSummary.pulled.kelas +
        pullSummary.pulled.siswa +
        pullSummary.pulled.absensi +
        pullSummary.pulled.hari_libur +
        pullSummary.pulled.pengumuman +
        pullSummary.pulled.pengaturan
      : 0;
    const message =
      pulledCount > 0
        ? `Sinkronisasi dua arah selesai (${pulledCount} data ditarik dari Supabase & seluruh data aplikasi tersinkron).`
        : summary.message;

    res.json({
      ...summary,
      message,
      pulled: pullSummary?.pulled,
      status: updatedStatus,
    });
  }
);

apiRouter.post(
  '/supabase/migrate-initial-data',
  requireAuth,
  requireAdmin,
  supabaseAdminActionLimiter,
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const includeUsers = req.body?.include_users !== false;
    const includeClasses = Boolean(req.body?.include_classes);
    const includeStudents = Boolean(req.body?.include_students);
    const includeAnnouncements = Boolean(req.body?.include_announcements);
    const includeAttendance = Boolean(req.body?.include_attendance);
    const includeHolidays = Boolean(req.body?.include_holidays);
    const includeSettings = Boolean(req.body?.include_settings);

    if (
      !includeUsers &&
      !includeClasses &&
      !includeStudents &&
      !includeAnnouncements &&
      !includeAttendance &&
      !includeHolidays &&
      !includeSettings
    ) {
      res.status(400).json({
        error: 'Pilih minimal satu jenis data yang akan disinkronkan ke Supabase.',
      });
      return;
    }

    const summary = await migrateInitialDataToSupabase({
      includeUsers,
      includeClasses,
      includeStudents,
      includeAnnouncements,
      includeAttendance,
      includeHolidays,
      includeSettings,
    });

    if (summary.schemaPending) {
      res.status(409).json({
        ok: false,
        schema_pending: true,
        error: summary.message,
        migrated: summary.migrated,
      });
      return;
    }

    const totalDone =
      summary.migrated.users +
      summary.migrated.siswa +
      summary.migrated.kelas +
      summary.migrated.pengumuman +
      summary.migrated.absensi +
      summary.migrated.hari_libur +
      summary.migrated.pengaturan;

    if (!summary.ok && totalDone === 0) {
      res.status(502).json({
        ok: false,
        error: summary.message,
        warnings: summary.warnings,
      });
      return;
    }

    const updatedStatus = await getSupabaseDetailedStatus();
    res.json({
      ...summary,
      status: updatedStatus,
    });
  }
);

apiRouter.post(
  '/supabase/reset-logs',
  requireAuth,
  requireAdmin,
  supabaseAdminActionLimiter,
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const resetAttendanceLogs = Boolean(req.body?.reset_attendance_logs);
    const resetTapEvents = Boolean(req.body?.reset_tap_events);
    const resetSyncLogs = Boolean(req.body?.reset_sync_logs);
    const scope = req.body?.scope === 'today' ? 'today' : 'all';

    if (!resetAttendanceLogs && !resetTapEvents && !resetSyncLogs) {
      res.status(400).json({
        error: 'Pilih minimal satu jenis log atau riwayat yang akan direset.',
      });
      return;
    }

    const result = await resetLogsAndHistoryInSupabase({
      resetAttendanceLogs,
      resetTapEvents,
      resetSyncLogs,
      scope,
    });

    if (resetAttendanceLogs || resetTapEvents) {
      broadcastEvent({ type: 'attendance:updated', payload: { reset: true, scope } });
    }

    const updatedStatus = await getSupabaseDetailedStatus();
    res.json({
      ...result,
      status: updatedStatus,
    });
  }
);


// ==========================================
// 4. DATA SISWA & REGISTRASI KARTU RFID (PAGINATED)
// ==========================================
apiRouter.get('/students', requireAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  enforceExpiredPasswordDeadlinesWithSync();
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 10, 100);

  let whereClause = 'WHERE 1=1';
  const params: Array<string | number> = [];

  if (classId) {
    whereClause += ' AND s.class_id = ?';
    params.push(classId);
  }

  if (statusFilter === 'active') {
    whereClause += ' AND s.is_active = 1';
  } else if (statusFilter === 'inactive') {
    whereClause += ' AND s.is_active = 0';
  } else if (statusFilter === 'pending_password') {
    whereClause += ' AND s.pending_password_hash IS NOT NULL';
  }

  if (search) {
    whereClause +=
      " AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ? OR LOWER(COALESCE(s.username, '')) LIKE ? OR LOWER(COALESCE(s.rfid_uid, '')) LIKE ?)";
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  const statsRow = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN s.rfid_uid IS NOT NULL AND s.rfid_uid != '' THEN 1 ELSE 0 END) AS registered_cards,
              SUM(CASE WHEN s.is_active = 1 THEN 1 ELSE 0 END) AS active_count,
              SUM(CASE WHEN s.pending_password_hash IS NOT NULL THEN 1 ELSE 0 END) AS pending_password_count
       FROM students s
       ${whereClause}`
    )
    .get(...params) as {
    total: number;
    registered_cards: number | null;
    active_count: number | null;
    pending_password_count: number | null;
  };

  const total = statsRow.total || 0;
  const totalRegisteredCards = Number(statsRow.registered_cards || 0);
  const totalActiveStudents = Number(statsRow.active_count || 0);
  const totalPendingPasswords = Number(statsRow.pending_password_count || 0);

  const rawStudents = db
    .prepare(
      `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
              s.full_name, s.gender, s.class_id, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              s.rfid_uid, s.parent_phone, s.is_active,
              COALESCE(s.missed_card_count, 0) AS missed_card_count,
              COALESCE(s.deactivated_reason, '') AS deactivated_reason,
              CASE WHEN s.password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_custom_password,
              s.password_verified_at,
              CASE WHEN s.pending_password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_pending_password,
              s.pending_password_requested_at
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  const students = rawStudents.map((row) => ({
    ...row,
    username: String(row.username || row.nisn || ''),
    is_active: Number(row.is_active ?? 1) === 1,
    missed_card_count: Number(row.missed_card_count ?? 0),
    deactivated_reason: String(row.deactivated_reason ?? ''),
    has_custom_password: Number(row.has_custom_password ?? 0) === 1,
    password_verified_at: row.password_verified_at ? String(row.password_verified_at) : null,
    has_pending_password: Number(row.has_pending_password ?? 0) === 1,
    pending_password_requested_at: row.pending_password_requested_at
      ? String(row.pending_password_requested_at)
      : null,
  }));

  res.json({
    students,
    totalRegisteredCards,
    totalActiveStudents,
    totalPendingPasswords,
    pagination: buildPaginationMeta(page, limit, total),
  });
});

apiRouter.get('/students/password-requests', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  autoVerifyStudentRequestsWithSync(undefined, true);
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 5, 100);

  const totalPendingRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM students WHERE pending_password_hash IS NOT NULL')
    .get() as { cnt: number };
  const totalPending = Number(totalPendingRow.cnt || 0);

  let whereClause = 'WHERE s.pending_password_hash IS NOT NULL';
  const params: Array<string | number> = [];
  if (search) {
    whereClause +=
      " AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ? OR LOWER(COALESCE(s.username, '')) LIKE ? OR LOWER(COALESCE(c.class_name, '')) LIKE ?)";
    const pat = `%${search}%`;
    params.push(pat, pat, pat, pat);
  }

  const filteredCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}`
    )
    .get(...params) as { cnt: number };
  const filteredTotal = Number(filteredCountRow.cnt || 0);

  const pagination = buildPaginationMeta(page, limit, filteredTotal);
  const safeOffset = (pagination.page - 1) * pagination.limit;

  const requests = db
    .prepare(
      `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username, s.full_name,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              COALESCE(s.pending_password_requested_at, '') AS pending_password_requested_at
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY s.pending_password_requested_at ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.limit, safeOffset);

  res.json({
    requests,
    totalPending,
    pagination,
  });
});

apiRouter.post('/students/password-verify-bulk', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const mode = req.body?.mode === 'all' ? 'all' : 'selected';
  const action = req.body?.action === 'reject' ? 'reject' : 'approve';
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];

  let targetIds: number[] = [];
  if (mode === 'all') {
    const rows = db
      .prepare('SELECT id FROM students WHERE pending_password_hash IS NOT NULL')
      .all() as Array<{ id: number }>;
    targetIds = rows.map((r) => r.id);
  } else {
    targetIds = Array.from(
      new Set<number>(
        rawIds.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0)
      )
    );
    if (targetIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal 1 siswa untuk diproses.' });
      return;
    }
    if (targetIds.length > 1000) {
      res.status(400).json({ error: 'Maksimal 1000 siswa per satu kali proses masal.' });
      return;
    }
  }

  if (targetIds.length === 0) {
    res.json({
      processedCount: 0,
      action,
      message: 'Tidak ada permintaan ganti password siswa yang menunggu verifikasi.',
    });
    return;
  }

  const { date, time } = getJakartaDateTime();
  const verifiedAt = `${date} ${time}`;
  const nowIso = new Date().toISOString();

  let processedCount = 0;
  const CHUNK = 400;

  db.exec('BEGIN TRANSACTION');
  try {
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const batch = targetIds.slice(i, i + CHUNK);
      const placeholders = batch.map(() => '?').join(',');
      if (action === 'approve') {
        const info = db
          .prepare(
            `UPDATE students
             SET password_hash = pending_password_hash,
                 pending_password_hash = NULL,
                 pending_password_requested_at = NULL,
                 password_verified_at = ?,
                 synced_to_supabase = 0
             WHERE id IN (${placeholders}) AND pending_password_hash IS NOT NULL`
          )
          .run(verifiedAt, ...batch);
        processedCount += Number(info.changes || 0);
      } else {
        const info = db
          .prepare(
            `UPDATE students
             SET pending_password_hash = NULL,
                 pending_password_requested_at = NULL,
                 first_login_at = CASE WHEN password_hash IS NULL THEN ? ELSE first_login_at END,
                 synced_to_supabase = 0
             WHERE id IN (${placeholders}) AND pending_password_hash IS NOT NULL`
          )
          .run(nowIso, ...batch);
        processedCount += Number(info.changes || 0);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Bulk password verify failed:', err);
    res.status(500).json({ error: 'Gagal memproses verifikasi password siswa secara masal.' });
    return;
  }

  if (processedCount > 0) {
    await pushPendingLocalChangesToSupabase().catch(() => {});
  }

  res.json({
    processedCount,
    action,
    message:
      action === 'approve'
        ? `${processedCount} permintaan ganti password siswa berhasil diverifikasi.`
        : `${processedCount} permintaan ganti password siswa ditolak.`,
  });
});

apiRouter.post('/students/:id/password-verify', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  const action = req.body?.action === 'reject' ? 'reject' : 'approve';

  if (!id) {
    res.status(400).json({ error: 'ID siswa tidak valid.' });
    return;
  }

  const student = db
    .prepare('SELECT id, full_name, pending_password_hash, password_hash FROM students WHERE id = ?')
    .get(id) as
    | { id: number; full_name: string; pending_password_hash: string | null; password_hash: string | null }
    | undefined;

  if (!student) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  if (!student.pending_password_hash) {
    res.status(400).json({ error: 'Tidak ada permintaan ganti password yang menunggu verifikasi.' });
    return;
  }

  if (action === 'approve') {
    const { date, time } = getJakartaDateTime();
    const verifiedAt = `${date} ${time}`;
    db.prepare(
      `UPDATE students
       SET password_hash = pending_password_hash,
           pending_password_hash = NULL,
           pending_password_requested_at = NULL,
           password_verified_at = ?,
           synced_to_supabase = 0
       WHERE id = ?`
    ).run(verifiedAt, id);

    await syncStudentToSupabase(id).catch(() => {});

    res.json({
      verified: true,
      action: 'approve',
      id,
      message: `Password baru ${student.full_name} berhasil diverifikasi dan sudah dapat digunakan untuk login.`,
    });
    return;
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE students
     SET pending_password_hash = NULL,
         pending_password_requested_at = NULL,
         first_login_at = CASE WHEN password_hash IS NULL THEN ? ELSE first_login_at END,
         synced_to_supabase = 0
     WHERE id = ?`
  ).run(nowIso, id);

  await syncStudentToSupabase(id).catch(() => {});

  res.json({
    verified: false,
    action: 'reject',
    id,
    message: `Permintaan ganti password ${student.full_name} ditolak. Password lama tetap berlaku.`,
  });
});

apiRouter.get('/students/reactivation-requests', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  autoVerifyStudentRequestsWithSync(undefined, true);

  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const { page, limit } = parsePagination(req, 5, 100);

  const totalPendingRow = db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM students WHERE is_active = 0 AND reactivation_requested_at IS NOT NULL'
    )
    .get() as { cnt: number };
  const totalPending = Number(totalPendingRow.cnt || 0);

  let whereClause = 'WHERE s.is_active = 0 AND s.reactivation_requested_at IS NOT NULL';
  const params: Array<string | number> = [];
  if (search) {
    whereClause +=
      " AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ? OR LOWER(COALESCE(s.username, '')) LIKE ? OR LOWER(COALESCE(c.class_name, '')) LIKE ?)";
    const pat = `%${search}%`;
    params.push(pat, pat, pat, pat);
  }

  const filteredCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}`
    )
    .get(...params) as { cnt: number };
  const filteredTotal = Number(filteredCountRow.cnt || 0);

  const pagination = buildPaginationMeta(page, limit, filteredTotal);
  const safeOffset = (pagination.page - 1) * pagination.limit;

  const rows = db
    .prepare(
      `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username, s.full_name,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              COALESCE(s.deactivated_reason, '') AS deactivated_reason,
              COALESCE(s.reactivation_requested_at, '') AS reactivation_requested_at,
              COALESCE(s.reactivation_note, '') AS reactivation_note
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY s.reactivation_requested_at ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.limit, safeOffset) as Array<{
    id: number;
    nisn: string;
    username: string;
    full_name: string;
    class_name: string;
    deactivated_reason: string;
    reactivation_requested_at: string;
    reactivation_note: string;
  }>;

  const requests = rows.map((r) => ({
    ...r,
    deactivated_reason_label: formatDeactivatedReasonLabelServer(r.deactivated_reason),
    auto_verify_at: computeAutoVerifyIso(r.reactivation_requested_at),
  }));

  res.json({
    requests,
    totalPending,
    pagination,
  });
});

apiRouter.post('/students/reactivation-verify-bulk', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const mode = req.body?.mode === 'all' ? 'all' : 'selected';
  const action = req.body?.action === 'reject' ? 'reject' : 'approve';
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];

  let targetIds: number[] = [];
  if (mode === 'all') {
    const rows = db
      .prepare('SELECT id FROM students WHERE is_active = 0 AND reactivation_requested_at IS NOT NULL')
      .all() as Array<{ id: number }>;
    targetIds = rows.map((r) => r.id);
  } else {
    targetIds = Array.from(
      new Set<number>(
        rawIds.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0)
      )
    );
    if (targetIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal 1 siswa untuk diproses.' });
      return;
    }
    if (targetIds.length > 1000) {
      res.status(400).json({ error: 'Maksimal 1000 siswa per satu kali proses masal.' });
      return;
    }
  }

  if (targetIds.length === 0) {
    res.json({
      processedCount: 0,
      action,
      message: 'Tidak ada pengajuan pengaktifan akun siswa yang menunggu verifikasi.',
    });
    return;
  }

  let processedCount = 0;
  const CHUNK = 400;

  db.exec('BEGIN TRANSACTION');
  try {
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const batch = targetIds.slice(i, i + CHUNK);
      const placeholders = batch.map(() => '?').join(',');
      if (action === 'approve') {
        const info = db
          .prepare(
            `UPDATE students
             SET is_active = 1,
                 missed_card_count = 0,
                 deactivated_reason = '',
                 first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
                 reactivation_requested_at = NULL,
                 reactivation_note = '',
                 synced_to_supabase = 0
             WHERE id IN (${placeholders}) AND is_active = 0 AND reactivation_requested_at IS NOT NULL`
          )
          .run(...batch);
        processedCount += Number(info.changes || 0);
      } else {
        const info = db
          .prepare(
            `UPDATE students
             SET reactivation_requested_at = NULL,
                 reactivation_note = '',
                 synced_to_supabase = 0
             WHERE id IN (${placeholders}) AND is_active = 0 AND reactivation_requested_at IS NOT NULL`
          )
          .run(...batch);
        processedCount += Number(info.changes || 0);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Bulk reactivation verify failed:', err);
    res.status(500).json({ error: 'Gagal memproses verifikasi pengaktifan akun secara masal.' });
    return;
  }

  if (processedCount > 0) {
    await pushPendingLocalChangesToSupabase().catch(() => {});
  }

  res.json({
    processedCount,
    action,
    message:
      action === 'approve'
        ? `${processedCount} akun siswa berhasil diverifikasi dan diaktifkan kembali.`
        : `${processedCount} pengajuan pengaktifan akun siswa ditolak.`,
  });
});

apiRouter.post('/students/:id/reactivation-verify', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  const action = req.body?.action === 'reject' ? 'reject' : 'approve';

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID siswa tidak valid.' });
    return;
  }

  const student = db
    .prepare('SELECT id, full_name, is_active, reactivation_requested_at FROM students WHERE id = ?')
    .get(id) as
    | { id: number; full_name: string; is_active: number; reactivation_requested_at: string | null }
    | undefined;

  if (!student) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  if (student.is_active === 1 || !student.reactivation_requested_at) {
    res.status(400).json({ error: 'Tidak ada pengajuan pengaktifan akun yang menunggu verifikasi.' });
    return;
  }

  if (action === 'approve') {
    db.prepare(
      `UPDATE students
       SET is_active = 1,
           missed_card_count = 0,
           deactivated_reason = '',
           first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
           reactivation_requested_at = NULL,
           reactivation_note = '',
           synced_to_supabase = 0
       WHERE id = ?`
    ).run(id);

    await syncStudentToSupabase(id).catch(() => {});

    res.json({
      verified: true,
      action: 'approve',
      id,
      message: `Akun ${student.full_name} berhasil diverifikasi dan diaktifkan kembali.`,
    });
    return;
  }

  db.prepare(
    `UPDATE students
     SET reactivation_requested_at = NULL,
         reactivation_note = '',
         synced_to_supabase = 0
     WHERE id = ?`
  ).run(id);

  await syncStudentToSupabase(id).catch(() => {});

  res.json({
    verified: false,
    action: 'reject',
    id,
    message: `Pengajuan pengaktifan akun ${student.full_name} ditolak. Akun tetap berstatus Nonaktif.`,
  });
});

function loadExistingStudentsForBulkSql(): {
  existingStudents: ExistingStudentRecord[];
  existingClassNames: string[];
} {
  const existingStudents = db
    .prepare(
      `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
              s.full_name, s.gender, s.rfid_uid, s.password_hash,
              COALESCE(c.class_name, '') AS class_name
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id`
    )
    .all() as unknown as ExistingStudentRecord[];

  const existingClasses = db.prepare('SELECT class_name FROM classes').all() as Array<{
    class_name: string;
  }>;

  return {
    existingStudents,
    existingClassNames: existingClasses.map((c) => c.class_name),
  };
}

function validateBulkStudentRows(
  rows: unknown[],
  importMode: BulkImportMode,
  resetBlankPasswordOnUpdate: boolean
) {
  const { existingStudents, existingClassNames } = loadExistingStudentsForBulkSql();
  const report = validateBulkStudentBatch({
    rows,
    existingStudents,
    existingClassNames,
    importMode,
    resetBlankPassword: resetBlankPasswordOnUpdate,
  });
  return { report, existingStudents };
}

apiRouter.get('/students/template', requireAuth, requireAdmin, (_req, res) => {
  const headers = [
    'NIS',
    'Nama',
    'Jenis Kelamin',
    'Kelas',
    'Username',
    'Password',
    'Nomor RFID',
  ];
  const sampleRows = [
    ['0081234520', 'Contoh Siswa Satu', 'L', 'X-1', 'siswa.satu', '', 'A1B2C3E1'],
    ['0081234521', 'Contoh Siswi Dua', 'P', 'X-2', '', 'Siswa@2026', ''],
  ];

  const lines = [
    headers.map(csvSafeCell).join(','),
    ...sampleRows.map((row) => row.map(csvSafeCell).join(',')),
  ];

  const csvContent = '\uFEFF' + lines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="template-upload-siswa.csv"');
  res.send(csvContent);
});

apiRouter.post('/students/bulk/validate', requireAuth, requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  const importMode = resolveBulkImportMode(req.body ?? {});
  const resetBlankPassword = Boolean(req.body?.resetBlankPassword);

  if (!rows || rows.length === 0) {
    res.status(400).json({ error: 'Data siswa untuk diperiksa masih kosong.' });
    return;
  }
  if (rows.length > 1000) {
    res.status(400).json({ error: 'Maksimal 1000 baris siswa per satu kali unggah.' });
    return;
  }

  const { report } = validateBulkStudentRows(rows, importMode, resetBlankPassword);
  res.json({
    mode: report.mode,
    summary: report.summary,
    items: report.items.map(({ rawPassword: _strip, patch: _patch, ...safeItem }) => safeItem),
  });
});

apiRouter.post('/students/bulk', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  const importMode = resolveBulkImportMode(req.body ?? {});
  const resetBlankPassword = Boolean(req.body?.resetBlankPassword);

  if (!rows || rows.length === 0) {
    res.status(400).json({ error: 'Data siswa untuk diimport masih kosong.' });
    return;
  }

  if (rows.length > 1000) {
    res.status(400).json({ error: 'Maksimal 1000 baris siswa per satu kali unggah.' });
    return;
  }

  const { report, existingStudents } = validateBulkStudentRows(
    rows,
    importMode,
    resetBlankPassword
  );

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const errors: Array<{ row: number; nisn: string; reason: string }> = [];

  const findClassByName = db.prepare('SELECT id FROM classes WHERE LOWER(class_name) = LOWER(?)');
  const insertClass = db.prepare(
    'INSERT INTO classes (class_name, homeroom_teacher_id, synced_to_supabase) VALUES (?, NULL, 0)'
  );
  const insertStudent = db.prepare(
    `INSERT INTO students (nisn, username, full_name, gender, class_id, rfid_uid, password_hash, password_verified_at, synced_to_supabase)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );
  const parkNisnStmt = db.prepare(
    'UPDATE students SET nisn = ?, synced_to_supabase = 0 WHERE id = ?'
  );
  const parkUsernameStmt = db.prepare(
    'UPDATE students SET username = ?, synced_to_supabase = 0 WHERE id = ?'
  );
  const parkRfidStmt = db.prepare(
    'UPDATE students SET rfid_uid = NULL, synced_to_supabase = 0 WHERE id = ?'
  );

  const nowInfo = getJakartaDateTime();
  const verifiedTimestamp = `${nowInfo.date} ${nowInfo.time}`;
  const swapPlan = computeTwoPhaseSwapPlan(report.items, existingStudents);
  const swapSuffix = Date.now().toString(36);

  db.exec('BEGIN TRANSACTION');
  try {
    // Phase 1: Temporarily park colliding unique fields (NIS / username / RFID) so swaps
    // update each student IN PLACE on their existing primary key `id`, keeping attendance_logs 100% intact.
    for (const park of swapPlan) {
      if (park.parkNisn) parkNisnStmt.run(`__swap_${park.studentId}_${swapSuffix}`, park.studentId);
      if (park.parkUsername) {
        parkUsernameStmt.run(`__swapu_${park.studentId}_${swapSuffix}`, park.studentId);
      }
      if (park.parkRfid) parkRfidStmt.run(park.studentId);
    }

    // Phase 2: Minimal field-level updates & inserts
    for (const item of report.items) {
      if (item.action === 'error' || item.action === 'skip') {
        skipped++;
        if (item.action === 'error') {
          errors.push({
            row: item.row,
            nisn: item.nisn || '-',
            reason: item.reason || 'Dilewati saat pengecekan.',
          });
        }
        continue;
      }

      const resolveClassId = (className: string): number | null => {
        if (!className || className === 'Belum Ada Kelas') return null;
        const existingClass = findClassByName.get(className) as { id: number } | undefined;
        if (existingClass) return existingClass.id;
        const createdClass = insertClass.run(className);
        return Number(createdClass.lastInsertRowid);
      };

      try {
        if (item.action === 'update' && item.existing_student_id) {
          const setClauses: string[] = ['synced_to_supabase = 0'];
          const bindValues: Array<string | number | null> = [];

          if (item.patch.nisn !== undefined) {
            setClauses.push('nisn = ?');
            bindValues.push(item.patch.nisn);
          }
          if (item.patch.username !== undefined) {
            setClauses.push('username = ?');
            bindValues.push(item.patch.username);
          }
          if (item.patch.full_name !== undefined) {
            setClauses.push('full_name = ?');
            bindValues.push(item.patch.full_name);
          }
          if (item.patch.gender !== undefined) {
            setClauses.push('gender = ?');
            bindValues.push(item.patch.gender);
          }
          if (item.patch.class_name !== undefined) {
            setClauses.push('class_id = ?');
            bindValues.push(resolveClassId(item.patch.class_name));
          }
          if (item.patch.rfid_uid !== undefined) {
            setClauses.push('rfid_uid = ?');
            bindValues.push(item.patch.rfid_uid);
          }

          // Strict guard: NEVER reset a student's already-changed custom password back to default
          if (
            !item.password_protected &&
            item.password_mode === 'custom' &&
            item.rawPassword.length >= 4
          ) {
            const nextHash = hashPassword(item.rawPassword);
            setClauses.push(
              'password_hash = ?',
              'pending_password_hash = NULL',
              'pending_password_requested_at = NULL',
              'password_verified_at = ?'
            );
            bindValues.push(nextHash, verifiedTimestamp);
          }

          bindValues.push(item.existing_student_id);
          db.prepare(`UPDATE students SET ${setClauses.join(', ')} WHERE id = ?`).run(
            ...bindValues
          );
          updated++;
        } else {
          const resolvedClassId = resolveClassId(item.class_name);
          const pwHash = item.password_mode === 'custom' ? hashPassword(item.rawPassword) : null;
          const pwVerified = pwHash ? verifiedTimestamp : null;
          insertStudent.run(
            item.nisn,
            item.username,
            item.full_name,
            item.gender,
            resolvedClassId,
            item.rfid_uid,
            pwHash,
            pwVerified
          );
          created++;
        }
      } catch (rowErr) {
        const msg = rowErr instanceof Error ? rowErr.message : '';
        skipped++;
        errors.push({
          row: item.row,
          nisn: item.nisn,
          reason: msg.includes('rfid_uid')
            ? 'Nomor RFID sudah digunakan siswa lain.'
            : msg.includes('username')
              ? 'Username sudah digunakan siswa lain.'
              : msg.includes('nisn')
                ? 'NIS sudah digunakan siswa lain.'
                : 'Data bentrok dengan siswa lain.',
        });
      }
    }

    db.exec('COMMIT');
  } catch (txErr) {
    db.exec('ROLLBACK');
    console.error('Bulk student import failed:', txErr);
    res.status(500).json({ error: 'Gagal memproses import masal data siswa.' });
    return;
  }

  if (created > 0 || updated > 0) {
    await pushPendingLocalChangesToSupabase().catch(() => {});
  }

  res.json({ created, updated, skipped, errors });
});

apiRouter.post('/students/bulk-delete', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : null;
  if (!rawIds || rawIds.length === 0) {
    res.status(400).json({ error: 'Pilih minimal 1 siswa untuk dihapus.' });
    return;
  }
  if (rawIds.length > 500) {
    res.status(400).json({ error: 'Maksimal 500 siswa per satu kali hapus masal.' });
    return;
  }

  const ids: number[] = Array.from(
    new Set<number>(
      rawIds
        .map((val: unknown) => Number(val))
        .filter((n: number) => Number.isInteger(n) && n > 0)
    )
  );

  if (ids.length === 0) {
    res.status(400).json({ error: 'Daftar ID siswa tidak valid.' });
    return;
  }

  const nisnsToDelete: string[] = [];
  let deletedCount = 0;

  db.exec('BEGIN TRANSACTION');
  try {
    const CHUNK = 400;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const batch = ids.slice(i, i + CHUNK);
      const placeholders = batch.map(() => '?').join(',');
      const found = db
        .prepare(`SELECT id, nisn FROM students WHERE id IN (${placeholders})`)
        .all(...batch) as Array<{ id: number; nisn: string }>;
      for (const row of found) {
        if (row.nisn) nisnsToDelete.push(row.nisn);
      }
      const info = db
        .prepare(`DELETE FROM students WHERE id IN (${placeholders})`)
        .run(...batch);
      deletedCount += Number(info.changes || 0);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Bulk delete students failed:', err);
    res.status(500).json({ error: 'Gagal menghapus data siswa secara masal.' });
    return;
  }

  if (nisnsToDelete.length > 0) {
    await deleteStudentsBulkFromSupabase(nisnsToDelete).catch(() => {});
  }

  res.json({
    deleted: deletedCount,
    message: `${deletedCount} data siswa beserta riwayat absensinya berhasil dihapus permanen.`,
  });
});

apiRouter.post('/students', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const nisn = typeof req.body?.nisn === 'string' ? req.body.nisn.trim() : '';
  const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';
  const gender = normalizeGender(req.body?.gender);
  const classId = req.body?.class_id ? Number(req.body.class_id) : null;
  const rawUid = typeof req.body?.rfid_uid === 'string' ? req.body.rfid_uid.trim().toUpperCase() : '';
  const rfidUid = rawUid.length > 0 ? rawUid : null;
  const parentPhone = typeof req.body?.parent_phone === 'string' ? req.body.parent_phone.trim() : '';
  const isAdmin = req.user?.role === 'admin';
  const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!nisn || !fullName) {
    res.status(400).json({ error: 'NISN dan Nama Lengkap siswa wajib diisi.' });
    return;
  }

  const parsedUsername = sanitizeStudentUsername(isAdmin ? req.body?.username : nisn, nisn);
  if (parsedUsername.error) {
    res.status(400).json({ error: parsedUsername.error });
    return;
  }

  let passwordHash: string | null = null;
  let passwordVerifiedAt: string | null = null;
  if (isAdmin && rawPassword.length > 0) {
    const pwErr = validateStrongStudentPassword(rawPassword);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    passwordHash = hashPassword(rawPassword);
    const nowInfo = getJakartaDateTime();
    passwordVerifiedAt = `${nowInfo.date} ${nowInfo.time}`;
  }

  try {
    const result = db
      .prepare(
        `INSERT INTO students (nisn, username, full_name, gender, class_id, rfid_uid, parent_phone, password_hash, password_verified_at, synced_to_supabase)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(
        nisn,
        parsedUsername.value,
        fullName,
        gender,
        classId,
        rfidUid,
        parentPhone,
        passwordHash,
        passwordVerifiedAt
      );
    const newStudentId = Number(result.lastInsertRowid);
    await syncStudentToSupabase(newStudentId).catch(() => {});
    res.status(201).json({
      id: newStudentId,
      nisn,
      username: parsedUsername.value,
      full_name: fullName,
      gender,
      class_id: classId,
      rfid_uid: rfidUid,
      parent_phone: parentPhone,
      has_custom_password: Boolean(passwordHash),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('rfid_uid')) {
      res.status(409).json({ error: 'Kartu RFID UID ini sudah terdaftar pada siswa lain.' });
      return;
    }
    if (msg.includes('username')) {
      res.status(409).json({ error: 'Username siswa ini sudah digunakan oleh siswa lain.' });
      return;
    }
    res.status(409).json({ error: 'NISN, username, atau RFID UID sudah terdaftar.' });
  }
});

apiRouter.put('/students/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  const nisn = typeof req.body?.nisn === 'string' ? req.body.nisn.trim() : '';
  const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';
  const gender = normalizeGender(req.body?.gender);
  const classId = req.body?.class_id ? Number(req.body.class_id) : null;
  const rawUid = typeof req.body?.rfid_uid === 'string' ? req.body.rfid_uid.trim().toUpperCase() : '';
  const rfidUid = rawUid.length > 0 ? rawUid : null;
  const parentPhone = typeof req.body?.parent_phone === 'string' ? req.body.parent_phone.trim() : '';
  const isAdmin = req.user?.role === 'admin';
  const resetPassword = isAdmin && Boolean(req.body?.reset_password);
  const rawPassword = isAdmin && typeof req.body?.password === 'string' ? req.body.password : '';
  const hasIsActive = typeof req.body?.is_active === 'boolean';
  const nextIsActive = req.body?.is_active ? 1 : 0;

  if (!Number.isInteger(id) || id <= 0 || !nisn || !fullName) {
    res.status(400).json({ error: 'Data siswa tidak lengkap.' });
    return;
  }

  const existingStudent = db
    .prepare("SELECT id, nisn, COALESCE(NULLIF(username, ''), nisn) AS username FROM students WHERE id = ?")
    .get(id) as { id: number; nisn: string; username: string } | undefined;

  if (!existingStudent) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  const nextUsernameInput = isAdmin && typeof req.body?.username === 'string' ? req.body.username : existingStudent.username;
  const parsedUsername = sanitizeStudentUsername(nextUsernameInput, nisn);
  if (parsedUsername.error) {
    res.status(400).json({ error: parsedUsername.error });
    return;
  }

  let newPasswordHash: string | null = null;
  let newVerifiedAt: string | null = null;
  if (isAdmin && rawPassword.length > 0) {
    const pwErr = validateStrongStudentPassword(rawPassword);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    newPasswordHash = hashPassword(rawPassword);
    const nowInfo = getJakartaDateTime();
    newVerifiedAt = `${nowInfo.date} ${nowInfo.time}`;
  }

  try {
    // Update core fields (and username when Admin edits)
    db.prepare(
      'UPDATE students SET nisn = ?, username = ?, full_name = ?, gender = ?, class_id = ?, rfid_uid = ?, parent_phone = ?, synced_to_supabase = 0 WHERE id = ?'
    ).run(nisn, parsedUsername.value, fullName, gender, classId, rfidUid, parentPhone, id);

    // Strictly Admin-only account controls (status & password management)
    if (isAdmin && hasIsActive) {
      if (nextIsActive === 1) {
        db.prepare(
          `UPDATE students
           SET is_active = 1,
               missed_card_count = 0,
               deactivated_reason = '',
               first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
               reactivation_requested_at = NULL,
               reactivation_note = '',
               synced_to_supabase = 0
           WHERE id = ?`
        ).run(id);
      } else {
        db.prepare(
          `UPDATE students
           SET is_active = 0,
               deactivated_reason = CASE
                 WHEN deactivated_reason IN ('auto_missed_card', 'auto_password_expired') THEN deactivated_reason
                 ELSE 'manual_admin'
               END,
               synced_to_supabase = 0
           WHERE id = ?`
        ).run(id);
      }
    }

    if (isAdmin && newPasswordHash) {
      db.prepare(
        `UPDATE students
         SET password_hash = ?, pending_password_hash = NULL, pending_password_requested_at = NULL, password_verified_at = ?, synced_to_supabase = 0
         WHERE id = ?`
      ).run(newPasswordHash, newVerifiedAt, id);
    } else if (isAdmin && resetPassword) {
      db.prepare(
        `UPDATE students
         SET password_hash = NULL,
             pending_password_hash = NULL,
             pending_password_requested_at = NULL,
             password_verified_at = NULL,
             first_login_at = NULL,
             synced_to_supabase = 0
         WHERE id = ?`
      ).run(id);
    }

    const updatedRow = db
      .prepare(
        `SELECT COALESCE(NULLIF(username, ''), nisn) AS username, is_active, missed_card_count, deactivated_reason,
                CASE WHEN password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_custom_password
         FROM students WHERE id = ?`
      )
      .get(id) as
      | {
          username: string;
          is_active: number;
          missed_card_count: number;
          deactivated_reason: string;
          has_custom_password: number;
        }
      | undefined;

    await syncStudentToSupabase(id, existingStudent.nisn).catch(() => {});

    res.json({
      id,
      nisn,
      username: updatedRow?.username ?? parsedUsername.value,
      full_name: fullName,
      gender,
      class_id: classId,
      rfid_uid: rfidUid,
      parent_phone: parentPhone,
      is_active: Number(updatedRow?.is_active ?? 1) === 1,
      missed_card_count: Number(updatedRow?.missed_card_count ?? 0),
      deactivated_reason: updatedRow?.deactivated_reason ?? '',
      has_custom_password: Number(updatedRow?.has_custom_password ?? 0) === 1,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('rfid_uid')) {
      res.status(409).json({ error: 'Kartu RFID UID sudah digunakan siswa lain.' });
      return;
    }
    if (msg.includes('username')) {
      res.status(409).json({ error: 'Username siswa sudah digunakan siswa lain.' });
      return;
    }
    res.status(409).json({ error: 'NISN, username, atau RFID UID bentrok dengan siswa lain.' });
  }
});

apiRouter.patch('/students/:id/status', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || typeof req.body?.is_active !== 'boolean') {
    res.status(400).json({ error: 'ID siswa dan status aktif (boolean) wajib diisi.' });
    return;
  }

  const nextActive = req.body.is_active ? 1 : 0;
  const info =
    nextActive === 1
      ? db
          .prepare(
            `UPDATE students
             SET is_active = 1,
                 missed_card_count = 0,
                 deactivated_reason = '',
                 first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
                 reactivation_requested_at = NULL,
                 reactivation_note = '',
                 synced_to_supabase = 0
             WHERE id = ?`
          )
          .run(id)
      : db
          .prepare(
            `UPDATE students
             SET is_active = 0,
                 deactivated_reason = CASE
                   WHEN deactivated_reason IN ('auto_missed_card', 'auto_password_expired') THEN deactivated_reason
                   ELSE 'manual_admin'
                 END,
                 synced_to_supabase = 0
             WHERE id = ?`
          )
          .run(id);

  if (Number(info.changes) === 0) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  const row = db
    .prepare('SELECT is_active, missed_card_count, deactivated_reason FROM students WHERE id = ?')
    .get(id) as { is_active: number; missed_card_count: number; deactivated_reason: string } | undefined;

  await syncStudentToSupabase(id).catch(() => {});

  res.json({
    id,
    is_active: Number(row?.is_active ?? nextActive) === 1,
    missed_card_count: Number(row?.missed_card_count ?? 0),
    deactivated_reason: row?.deactivated_reason ?? '',
  });
});

apiRouter.get('/students/bulk-status-targets', requireAuth, requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const scope = req.query.scope === 'class' ? 'class' : 'all';
  const classIdRaw = Number(req.query.class_id);
  const targetActive = req.query.target_active !== 'false';

  let scopeLabel = 'Semua Siswa';
  let rows: Array<{ id: number; full_name: string; class_name: string; is_active: number }> = [];

  if (scope === 'class' && Number.isInteger(classIdRaw) && classIdRaw > 0) {
    const cls = db
      .prepare('SELECT id, class_name FROM classes WHERE id = ?')
      .get(classIdRaw) as { id: number; class_name: string } | undefined;
    if (!cls) {
      res.status(404).json({ error: 'Kelas yang dipilih tidak ditemukan.' });
      return;
    }
    scopeLabel = `Kelas ${cls.class_name}`;
    rows = db
      .prepare(
        `SELECT s.id, s.full_name, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name, s.is_active
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.class_id = ?
         ORDER BY s.full_name ASC`
      )
      .all(classIdRaw) as Array<{ id: number; full_name: string; class_name: string; is_active: number }>;
  } else {
    rows = db
      .prepare(
        `SELECT s.id, s.full_name, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name, s.is_active
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         ORDER BY c.class_name ASC, s.full_name ASC`
      )
      .all() as Array<{ id: number; full_name: string; class_name: string; is_active: number }>;
  }

  const targetFlag = targetActive ? 1 : 0;
  const matching = rows.filter((r) => Number(r.is_active) !== targetFlag);

  res.json({
    scope,
    scopeLabel,
    totalInScope: rows.length,
    matchingCount: matching.length,
    alreadyTargetCount: rows.length - matching.length,
    ids: matching.map((r) => r.id),
    sampleNames: matching.slice(0, 5).map((r) => `${r.full_name} (${r.class_name})`),
  });
});

apiRouter.post('/students/bulk-status', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (typeof req.body?.is_active !== 'boolean') {
    res.status(400).json({ error: 'Status aktif/nonaktif (boolean) wajib dipilih.' });
    return;
  }

  const rawIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids: number[] = Array.from(
    new Set<number>(
      rawIds
        .map((v) => Number(v))
        .filter((v): v is number => Number.isInteger(v) && v > 0)
    )
  ).slice(0, 200);

  if (ids.length === 0) {
    res.status(400).json({ error: 'Pilih minimal 1 data siswa untuk diperbarui.' });
    return;
  }

  const nextActive = req.body.is_active;
  const cleanReason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 200)
      : 'manual_admin';

  const stmt = nextActive
    ? db.prepare(
        `UPDATE students
         SET is_active = 1,
             missed_card_count = 0,
             deactivated_reason = '',
             first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
             reactivation_requested_at = NULL,
             reactivation_note = '',
             synced_to_supabase = 0
         WHERE id = ?`
      )
    : db.prepare(
        `UPDATE students
         SET is_active = 0,
             deactivated_reason = ?,
             synced_to_supabase = 0
         WHERE id = ?`
      );

  let updated = 0;
  db.exec('BEGIN TRANSACTION');
  try {
    for (const id of ids) {
      const info = nextActive ? stmt.run(id) : stmt.run(cleanReason, id);
      if (Number(info.changes) > 0) updated++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui status siswa masal.',
    });
    return;
  }

  await Promise.allSettled(ids.map((id) => syncStudentToSupabase(id)));

  res.json({
    updated,
    is_active: nextActive,
    message: nextActive
      ? `${updated} siswa berhasil diaktifkan.`
      : `${updated} siswa berhasil dinonaktifkan.`,
  });
});

apiRouter.delete('/students/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID siswa tidak valid.' });
    return;
  }
  const prev = db.prepare('SELECT nisn FROM students WHERE id = ?').get(id) as { nisn: string } | undefined;
  const result = db.prepare('DELETE FROM students WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }
  if (prev?.nisn) {
    await deleteStudentFromSupabase(prev.nisn).catch(() => {});
  }
  res.json({ deleted: true });
});

// ==========================================
// 5. ABSENSI MANUAL & REKAP LAPORAN (PAGINATED)
// ==========================================
apiRouter.get('/attendance/roster', requireAuth, requireRoles('admin', 'piket'), async (req, res) => {
  await syncFromSupabaseToLocal({ throttleMs: 15_000 }).catch(() => {});
  const { date: today } = getJakartaDateTime();
  const date = typeof req.query.date === 'string' && req.query.date ? req.query.date : today;
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 10, 100);

  let baseWhereClause = 'WHERE 1=1';
  const baseFilterParams: Array<string | number> = [];

  if (classId) {
    baseWhereClause += ' AND s.class_id = ?';
    baseFilterParams.push(classId);
  }
  if (search) {
    baseWhereClause += ' AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ?)';
    const pat = `%${search}%`;
    baseFilterParams.push(pat, pat);
  }

  let statusClause = '';
  const statusParams: Array<string | number> = [];
  if (rawStatus === 'belum') {
    statusClause = ' AND a.id IS NULL';
  } else if (rawStatus === 'sudah') {
    statusClause = ' AND a.id IS NOT NULL';
  } else if (['hadir', 'terlambat', 'sakit', 'izin', 'alpa'].includes(rawStatus)) {
    statusClause = ' AND a.status = ?';
    statusParams.push(rawStatus);
  }

  const filteredWhereClause = `${baseWhereClause}${statusClause}`;
  const filteredParams = [...baseFilterParams, ...statusParams];

  // Summary counts across all students matching date/class/search (independent of selected status tab)
  const countsRow = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END) AS sudah_count,
              SUM(CASE WHEN a.status IN ('hadir', 'terlambat') THEN 1 ELSE 0 END) AS hadir_terlambat_count,
              SUM(CASE WHEN a.status = 'hadir' THEN 1 ELSE 0 END) AS hadir_count,
              SUM(CASE WHEN a.status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat_count,
              SUM(CASE WHEN a.status = 'sakit' THEN 1 ELSE 0 END) AS sakit_count,
              SUM(CASE WHEN a.status = 'izin' THEN 1 ELSE 0 END) AS izin_count,
              SUM(CASE WHEN a.status = 'alpa' THEN 1 ELSE 0 END) AS alpa_count,
              SUM(CASE WHEN a.status IN ('izin', 'sakit') THEN 1 ELSE 0 END) AS izin_sakit_count,
              SUM(CASE WHEN a.id IS NULL THEN 1 ELSE 0 END) AS belum_count
       FROM students s
       LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
       ${baseWhereClause}`
    )
    .get(date, ...baseFilterParams) as {
    total: number;
    sudah_count: number | null;
    hadir_terlambat_count: number | null;
    hadir_count: number | null;
    terlambat_count: number | null;
    sakit_count: number | null;
    izin_count: number | null;
    alpa_count: number | null;
    izin_sakit_count: number | null;
    belum_count: number | null;
  };

  const filteredTotal = statusClause
    ? (
        db
          .prepare(
            `SELECT COUNT(*) AS total
             FROM students s
             LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
             ${filteredWhereClause}`
          )
          .get(date, ...filteredParams) as { total: number }
      ).total || 0
    : countsRow.total || 0;

  // Always prioritize students who have NOT recorded attendance yet (a.id IS NULL) first
  const rawRoster = db
    .prepare(
      `SELECT s.id AS student_id, s.nisn, s.full_name, s.rfid_uid, s.class_id, s.is_active,
              COALESCE(s.missed_card_count, 0) AS missed_card_count,
              COALESCE(s.deactivated_reason, '') AS deactivated_reason,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              a.id AS log_id, a.check_in_time, a.check_out_time, a.status,
              COALESCE(a.card_issue_reason, '') AS card_issue_reason,
              COALESCE(a.notes, '') AS notes,
              COALESCE(a.is_locked, 1) AS is_locked
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
       ${filteredWhereClause}
       ORDER BY CASE WHEN a.id IS NULL THEN 0 ELSE 1 END ASC, c.class_name ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(date, ...filteredParams, limit, offset) as Array<Record<string, unknown>>;

  const checkInLimit = getCheckInLimitSetting();
  const roster = rawRoster.map((row) =>
    withLateInfo(
      {
        ...row,
        is_active: Number(row.is_active ?? 1) === 1,
        missed_card_count: Number(row.missed_card_count ?? 0),
        deactivated_reason: String(row.deactivated_reason ?? ''),
        card_issue_reason: String(row.card_issue_reason ?? ''),
        is_locked: row.log_id != null ? Number(row.is_locked ?? 1) === 1 : false,
      },
      checkInLimit
    )
  );

  const dayStatus = getDayStatus(date);

  res.json({
    date,
    dayStatus,
    summary: {
      total: Number(countsRow.total || 0),
      hadirCount: Number(countsRow.hadir_terlambat_count || 0),
      izinSakitCount: Number(countsRow.izin_sakit_count || 0),
      belumCount: Number(countsRow.belum_count || 0),
      sudahCount: Number(countsRow.sudah_count || 0),
      byStatus: {
        hadir: Number(countsRow.hadir_count || 0),
        terlambat: Number(countsRow.terlambat_count || 0),
        sakit: Number(countsRow.sakit_count || 0),
        izin: Number(countsRow.izin_count || 0),
        alpa: Number(countsRow.alpa_count || 0),
      },
    },
    roster,
    pagination: buildPaginationMeta(page, limit, filteredTotal),
  });
});

const CARD_ISSUE_LABELS: Record<'kartu_hilang' | 'kartu_ketinggalan', string> = {
  kartu_hilang: 'Kartu hilang',
  kartu_ketinggalan: 'Kartu ketinggalan',
};

const MISSED_CARD_AUTO_DEACTIVATE_THRESHOLD = 3;

apiRouter.post('/attendance/manual', requireAuth, requireRoles('admin', 'piket'), async (req, res) => {
  const studentId = Number(req.body?.student_id);
  const { date: today, time } = getJakartaDateTime();
  const rawDate = typeof req.body?.date === 'string' && req.body.date.trim() ? req.body.date.trim() : today;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;
  const status = typeof req.body?.status === 'string' ? req.body.status : '';
  const rawReason = typeof req.body?.card_issue_reason === 'string' ? req.body.card_issue_reason.trim() : '';
  const checkInTime =
    typeof req.body?.check_in_time === 'string' && req.body.check_in_time.trim()
      ? req.body.check_in_time.trim()
      : null;
  const checkOutTime =
    typeof req.body?.check_out_time === 'string' && req.body.check_out_time.trim()
      ? req.body.check_out_time.trim()
      : null;
  const rawNotes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';

  const validStatuses = ['hadir', 'terlambat', 'izin', 'sakit', 'alpa'];
  const validCardReasons = ['', 'kartu_hilang', 'kartu_ketinggalan'];
  if (!studentId || !validStatuses.includes(status)) {
    res.status(400).json({ error: 'Student ID dan status valid wajib diisi.' });
    return;
  }
  if (!validCardReasons.includes(rawReason)) {
    res.status(400).json({ error: 'Pilihan keterangan kartu tidak valid.' });
    return;
  }

  const cardIssueReason = rawReason as '' | 'kartu_hilang' | 'kartu_ketinggalan';

  const student = db
    .prepare(
      'SELECT id, nisn, full_name, is_active, COALESCE(missed_card_count, 0) AS missed_card_count, COALESCE(deactivated_reason, \'\') AS deactivated_reason FROM students WHERE id = ?'
    )
    .get(studentId) as
    | {
        id: number;
        nisn: string;
        full_name: string;
        is_active: number;
        missed_card_count: number;
        deactivated_reason: string;
      }
    | undefined;

  if (!student) {
    res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
    return;
  }

  // Normalize note so card issue reason & lateness duration stay clean while keeping manual notes optional
  const cleanExtraNotes = rawNotes
    .replace(/^(Kartu hilang|Kartu ketinggalan)(\s*-\s*)?/i, '')
    .trim();
  let baseManualNotes = rawNotes;
  if (cardIssueReason) {
    const label = CARD_ISSUE_LABELS[cardIssueReason];
    baseManualNotes =
      cleanExtraNotes && cleanExtraNotes.toLowerCase() !== 'input manual'
        ? `${label} - ${cleanExtraNotes}`
        : label;
  }

  const finalCheckIn =
    (status === 'hadir' || status === 'terlambat') && !checkInTime ? time : checkInTime;
  const checkInLimit = getCheckInLimitSetting();
  const lateInfo = status === 'terlambat' ? computeLateDetail(finalCheckIn, checkInLimit) : null;
  const finalNotes = buildAttendanceNotesWithLate(
    baseManualNotes,
    status,
    lateInfo?.lateDetail ?? null
  );

  let nextMissedCount = Number(student.missed_card_count || 0);
  let nextIsActive = Number(student.is_active ?? 1);
  let nextDeactivatedReason = student.deactivated_reason || '';
  let autoDeactivated = false;

  db.exec('BEGIN TRANSACTION');
  try {
    const existingLog = db
      .prepare(
        'SELECT id, COALESCE(is_locked, 1) AS is_locked, COALESCE(card_issue_reason, \'\') AS card_issue_reason FROM attendance_logs WHERE student_id = ? AND date = ?'
      )
      .get(studentId, date) as { id: number; is_locked: number; card_issue_reason: string } | undefined;

    if (existingLog && Number(existingLog.is_locked ?? 1) === 1) {
      db.exec('ROLLBACK');
      res.status(423).json({
        error:
          'Data absensi siswa ini sudah terkunci karena sudah melakukan absensi. Admin harus membuka kunci (Unlock) terlebih dahulu jika terjadi kekeliruan data.',
      });
      return;
    }

    const prevReason = existingLog?.card_issue_reason ?? '';
    const wasMissed = prevReason === 'kartu_ketinggalan';
    const isMissed = cardIssueReason === 'kartu_ketinggalan';

    if (!wasMissed && isMissed) {
      nextMissedCount = nextMissedCount + 1;
    } else if (wasMissed && !isMissed) {
      nextMissedCount = Math.max(0, nextMissedCount - 1);
    }

    if (isMissed && nextMissedCount >= MISSED_CARD_AUTO_DEACTIVATE_THRESHOLD) {
      if (nextIsActive === 1) {
        autoDeactivated = true;
      }
      nextIsActive = 0;
      nextDeactivatedReason = 'auto_missed_card';
    }

    db.prepare(
      `INSERT INTO attendance_logs (student_id, date, check_in_time, check_out_time, status, card_issue_reason, notes, is_locked, synced_to_supabase, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'))
       ON CONFLICT(student_id, date) DO UPDATE SET
         check_in_time = excluded.check_in_time,
         check_out_time = excluded.check_out_time,
         status = excluded.status,
         card_issue_reason = excluded.card_issue_reason,
         notes = excluded.notes,
         is_locked = 1,
         synced_to_supabase = 0,
         updated_at = datetime('now')`
    ).run(studentId, date, finalCheckIn, checkOutTime, status, cardIssueReason, finalNotes);

    if (
      nextMissedCount !== Number(student.missed_card_count || 0) ||
      nextIsActive !== Number(student.is_active ?? 1) ||
      nextDeactivatedReason !== (student.deactivated_reason || '')
    ) {
      db.prepare(
        'UPDATE students SET missed_card_count = ?, is_active = ?, deactivated_reason = ?, synced_to_supabase = 0 WHERE id = ?'
      ).run(nextMissedCount, nextIsActive, nextDeactivatedReason, studentId);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Failed to save manual attendance:', err);
    res.status(500).json({ error: 'Gagal menyimpan absensi manual.' });
    return;
  }

  broadcastEvent({
    type: 'attendance:updated',
    payload: { studentId, date, status, cardIssueReason, autoDeactivated, isLocked: true },
  });

  await mirrorAbsensiToSupabase({
    siswa_id: studentId,
    nisn: student.nisn,
    tanggal: date,
    jam_masuk: finalCheckIn,
    jam_pulang: checkOutTime,
    status,
    card_issue_reason: cardIssueReason,
    keterangan: finalNotes,
  }).catch(() => {});
  if (
    nextMissedCount !== Number(student.missed_card_count || 0) ||
    nextIsActive !== Number(student.is_active ?? 1)
  ) {
    await syncStudentToSupabase(studentId).catch(() => {});
  }

  res.json({
    saved: true,
    student_id: studentId,
    date,
    status,
    card_issue_reason: cardIssueReason,
    notes: finalNotes,
    check_in_time: finalCheckIn,
    check_out_time: checkOutTime,
    is_locked: true,
    missed_card_count: nextMissedCount,
    is_active: nextIsActive === 1,
    auto_deactivated: autoDeactivated,
    deactivated_reason: nextDeactivatedReason,
    late_minutes: lateInfo?.lateMinutes ?? null,
    late_detail: lateInfo?.lateDetail ?? null,
  });
});

apiRouter.get(
  '/attendance/manual/checkin-bulk-targets',
  requireAuth,
  requireRoles('admin', 'piket'),
  (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { date: today, time: nowTime } = getJakartaDateTime();
    const rawDate =
      typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : today;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;
    const scope = req.query.scope === 'class' ? 'class' : 'all';
    const classIdRaw = Number(req.query.class_id);
    const includeInactive = req.query.include_inactive === 'true';

    const checkInLimit = getCheckInLimitSetting();

    let scopeLabel = 'Semua Siswa';
    let rows: Array<{
      id: number;
      full_name: string;
      class_name: string;
      is_active: number;
      has_log: number;
    }> = [];

    if (scope === 'class' && Number.isInteger(classIdRaw) && classIdRaw > 0) {
      const cls = db
        .prepare('SELECT id, class_name FROM classes WHERE id = ?')
        .get(classIdRaw) as { id: number; class_name: string } | undefined;
      if (!cls) {
        res.status(404).json({ error: 'Kelas yang dipilih tidak ditemukan.' });
        return;
      }
      scopeLabel = `Kelas ${cls.class_name}`;
      rows = db
        .prepare(
          `SELECT s.id, s.full_name, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
                  s.is_active,
                  CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END AS has_log
           FROM students s
           LEFT JOIN classes c ON c.id = s.class_id
           LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
           WHERE s.class_id = ?
           ORDER BY s.full_name ASC`
        )
        .all(date, classIdRaw) as typeof rows;
    } else {
      rows = db
        .prepare(
          `SELECT s.id, s.full_name, COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
                  s.is_active,
                  CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END AS has_log
           FROM students s
           LEFT JOIN classes c ON c.id = s.class_id
           LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date = ?
           ORDER BY c.class_name ASC, s.full_name ASC`
        )
        .all(date) as typeof rows;
    }

    let alreadyCheckedInCount = 0;
    let inactiveSkippedCount = 0;
    const eligible: typeof rows = [];

    for (const row of rows) {
      if (Number(row.has_log) === 1) {
        alreadyCheckedInCount += 1;
        continue;
      }
      if (!includeInactive && Number(row.is_active) === 0) {
        inactiveSkippedCount += 1;
        continue;
      }
      eligible.push(row);
    }

    res.json({
      date,
      scope,
      scopeLabel,
      checkInLimit,
      defaultCheckInTime: date === today ? nowTime.slice(0, 5) : checkInLimit,
      totalInScope: rows.length,
      matchingCount: eligible.length,
      alreadyCheckedInCount,
      inactiveSkippedCount,
      ids: eligible.map((r) => r.id),
      sampleNames: eligible.slice(0, 5).map((r) => `${r.full_name} (${r.class_name})`),
    });
  }
);

apiRouter.post(
  '/attendance/manual/checkin-bulk',
  requireAuth,
  requireRoles('admin', 'piket'),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { date: today, time: nowTime } = getJakartaDateTime();
    const rawDate =
      typeof req.body?.date === 'string' && req.body.date.trim() ? req.body.date.trim() : today;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;

    if (date > today) {
      res.status(400).json({ error: 'Tidak dapat mencatat absen masuk untuk tanggal yang akan datang.' });
      return;
    }

    const allowedStatuses = new Set(['hadir', 'terlambat', 'izin', 'sakit', 'alpa']);
    const status =
      typeof req.body?.status === 'string' && allowedStatuses.has(req.body.status)
        ? (req.body.status as 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa')
        : 'hadir';

    const rawIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids: number[] = Array.from(
      new Set<number>(
        rawIds.map((v) => Number(v)).filter((v): v is number => Number.isInteger(v) && v > 0)
      )
    ).slice(0, 200);

    if (ids.length === 0) {
      res.status(400).json({ error: 'Pilih minimal 1 siswa untuk dicatat absen masuk masal.' });
      return;
    }

    const cardIssueReason =
      req.body?.card_issue_reason === 'kartu_ketinggalan' ||
      req.body?.card_issue_reason === 'kartu_hilang'
        ? (req.body.card_issue_reason as 'kartu_ketinggalan' | 'kartu_hilang')
        : '';
    const baseNotes =
      typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';

    const checkInLimit = getCheckInLimitSetting();
    const rawTime = typeof req.body?.check_in_time === 'string' ? req.body.check_in_time.trim() : '';
    const normalizedTime =
      rawTime && /^\d{2}:\d{2}(:\d{2})?$/.test(rawTime)
        ? rawTime.length === 5
          ? `${rawTime}:00`
          : rawTime
        : date === today
          ? nowTime
          : `${checkInLimit}:00`;

    const finalCheckIn = status === 'hadir' || status === 'terlambat' ? normalizedTime : null;
    const lateInfo = status === 'terlambat' ? computeLateDetail(finalCheckIn, checkInLimit) : null;
    const finalNotes = buildAttendanceNotesWithLate(
      baseNotes,
      status,
      lateInfo?.lateDetail ?? null
    );

    let saved = 0;
    let skipped = 0;
    let autoDeactivated = 0;
    const savedStudents: Array<{ id: number; nisn: string; changedStudentMeta: boolean }> = [];

    const existingStmt = db.prepare(
      'SELECT id FROM attendance_logs WHERE student_id = ? AND date = ?'
    );
    const studentStmt = db.prepare(
      'SELECT id, nisn, missed_card_count, is_active FROM students WHERE id = ?'
    );
    const insertLogStmt = db.prepare(
      `INSERT INTO attendance_logs
         (student_id, date, check_in_time, check_out_time, status, card_issue_reason, notes, is_locked, synced_to_supabase, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 1, 0, datetime('now'))`
    );
    const updateStuMissedStmt = db.prepare(
      'UPDATE students SET missed_card_count = ?, is_active = ?, deactivated_reason = ?, synced_to_supabase = 0 WHERE id = ?'
    );

    db.exec('BEGIN TRANSACTION');
    try {
      for (const studentId of ids) {
        const existing = existingStmt.get(studentId, date) as { id: number } | undefined;
        if (existing) {
          skipped += 1;
          continue;
        }
        const stu = studentStmt.get(studentId) as
          | { id: number; nisn: string; missed_card_count: number; is_active: number }
          | undefined;
        if (!stu) {
          skipped += 1;
          continue;
        }

        insertLogStmt.run(studentId, date, finalCheckIn, status, cardIssueReason, finalNotes);
        saved += 1;

        let changedMeta = false;
        if (cardIssueReason === 'kartu_ketinggalan') {
          const nextMissed = Number(stu.missed_card_count || 0) + 1;
          const nextActive = nextMissed >= 3 ? 0 : Number(stu.is_active ?? 1);
          const nextReason = nextMissed >= 3 ? 'auto_missed_card' : '';
          if (nextMissed >= 3) autoDeactivated += 1;
          updateStuMissedStmt.run(nextMissed, nextActive, nextReason, studentId);
          changedMeta = true;
        }

        savedStudents.push({ id: studentId, nisn: stu.nisn, changedStudentMeta: changedMeta });
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Failed to save bulk manual check-in:', err);
      res.status(500).json({ error: 'Gagal menyimpan bulk absen masuk.' });
      return;
    }

    if (saved > 0) {
      broadcastEvent({
        type: 'attendance:updated',
        payload: { date, status, bulkCount: saved },
      });
      await Promise.allSettled(
        savedStudents.map(async (s) => {
          await mirrorAbsensiToSupabase({
            siswa_id: s.id,
            nisn: s.nisn,
            tanggal: date,
            jam_masuk: finalCheckIn,
            jam_pulang: null,
            status,
            card_issue_reason: cardIssueReason,
            keterangan: finalNotes,
          });
          if (s.changedStudentMeta) {
            await syncStudentToSupabase(s.id);
          }
        })
      );
    }

    res.json({
      saved,
      skipped,
      autoDeactivated,
      date,
      status,
      check_in_time: finalCheckIn,
      message: `Berhasil mencatat absen masuk masal (${status.toUpperCase()}) untuk ${saved} siswa.`,
    });
  }
);

apiRouter.post('/attendance/manual/unlock', requireAuth, requireAdmin, (req, res) => {
  const studentId = Number(req.body?.student_id);
  const { date: today } = getJakartaDateTime();
  const rawDate = typeof req.body?.date === 'string' && req.body.date.trim() ? req.body.date.trim() : today;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;

  if (!Number.isInteger(studentId) || studentId <= 0) {
    res.status(400).json({ error: 'Student ID tidak valid.' });
    return;
  }

  const existing = db
    .prepare('SELECT id FROM attendance_logs WHERE student_id = ? AND date = ?')
    .get(studentId, date) as { id: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Data absensi siswa pada tanggal tersebut belum ada.' });
    return;
  }

  db.prepare("UPDATE attendance_logs SET is_locked = 0, updated_at = datetime('now') WHERE id = ?").run(existing.id);

  broadcastEvent({
    type: 'attendance:updated',
    payload: { studentId, date, isLocked: false },
  });

  res.json({ unlocked: true, student_id: studentId, date, is_locked: false });
});

apiRouter.post('/attendance/manual/lock', requireAuth, requireAdmin, (req, res) => {
  const studentId = Number(req.body?.student_id);
  const { date: today } = getJakartaDateTime();
  const rawDate = typeof req.body?.date === 'string' && req.body.date.trim() ? req.body.date.trim() : today;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;

  if (!Number.isInteger(studentId) || studentId <= 0) {
    res.status(400).json({ error: 'Student ID tidak valid.' });
    return;
  }

  const existing = db
    .prepare('SELECT id FROM attendance_logs WHERE student_id = ? AND date = ?')
    .get(studentId, date) as { id: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Data absensi siswa pada tanggal tersebut belum ada.' });
    return;
  }

  db.prepare("UPDATE attendance_logs SET is_locked = 1, updated_at = datetime('now') WHERE id = ?").run(existing.id);

  broadcastEvent({
    type: 'attendance:updated',
    payload: { studentId, date, isLocked: true },
  });

  res.json({ locked: true, student_id: studentId, date, is_locked: true });
});

apiRouter.get('/attendance/reports', requireAuth, (req, res) => {
  const { date: today } = getJakartaDateTime();
  const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : today;
  const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : today;
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const isPrintAll = req.query.printAll === '1';
  const { page, limit, offset } = isPrintAll
    ? { page: 1, limit: 2000, offset: 0 }
    : parsePagination(req, 15, 100);

  let whereClause = 'WHERE a.date >= ? AND a.date <= ?';
  const params: Array<string | number> = [startDate, endDate];

  if (classId) {
    whereClause += ' AND s.class_id = ?';
    params.push(classId);
  }
  if (status) {
    whereClause += ' AND a.status = ?';
    params.push(status);
  }
  if (search) {
    whereClause += ' AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ?)';
    const pat = `%${search}%`;
    params.push(pat, pat);
  }

  const statsRow = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN a.status = 'hadir' THEN 1 ELSE 0 END) AS hadir,
              SUM(CASE WHEN a.status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat,
              SUM(CASE WHEN a.status IN ('izin', 'sakit') THEN 1 ELSE 0 END) AS izin_sakit,
              SUM(CASE WHEN a.status = 'alpa' THEN 1 ELSE 0 END) AS alpa
       FROM attendance_logs a
       JOIN students s ON s.id = a.student_id
       ${whereClause}`
    )
    .get(...params) as {
    total: number;
    hadir: number | null;
    terlambat: number | null;
    izin_sakit: number | null;
    alpa: number | null;
  };

  const total = statsRow.total || 0;

  const rawRecords = db
    .prepare(
      `SELECT a.id, a.date, a.check_in_time, a.check_out_time, a.status, a.notes,
              s.nisn, s.full_name, COALESCE(c.class_name, '-') AS class_name
       FROM attendance_logs a
       JOIN students s ON s.id = a.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY a.date DESC, c.class_name ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  const checkInLimit = getCheckInLimitSetting();
  const records = rawRecords.map((row) => withLateInfo(row, checkInLimit));

  res.json({
    startDate,
    endDate,
    stats: {
      total,
      hadir: Number(statsRow.hadir || 0),
      terlambat: Number(statsRow.terlambat || 0),
      izinSakit: Number(statsRow.izin_sakit || 0),
      alpa: Number(statsRow.alpa || 0),
    },
    records,
    pagination: buildPaginationMeta(page, limit, total),
  });
});

// Optimized per-student attendance summary: paginates students in SQL first, then aggregates only those IDs
function buildStudentAttendanceSummary(
  startDate: string,
  endDate: string,
  classId: number | null,
  search: string,
  paging?: { page: number; limit: number; offset: number }
) {
  const periodInfo = countEffectiveSchoolDays(startDate, endDate);

  let whereClause = 'WHERE 1=1';
  const stuParams: Array<string | number> = [];
  if (classId) {
    whereClause += ' AND s.class_id = ?';
    stuParams.push(classId);
  }
  if (search) {
    whereClause += ' AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ?)';
    const pat = `%${search}%`;
    stuParams.push(pat, pat);
  }

  const totalStudents = (
    db.prepare(`SELECT COUNT(*) AS count FROM students s ${whereClause}`).get(...stuParams) as { count: number }
  ).count;

  let stuQuery = `
    SELECT s.id AS student_id, s.nisn, s.full_name,
           COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
    FROM students s
    LEFT JOIN classes c ON c.id = s.class_id
    ${whereClause}
    ORDER BY c.class_name ASC, s.full_name ASC
  `;

  const studentsList = (
    paging
      ? db.prepare(`${stuQuery} LIMIT ? OFFSET ?`).all(...stuParams, paging.limit, paging.offset)
      : db.prepare(stuQuery).all(...stuParams)
  ) as Array<{
    student_id: number;
    nisn: string;
    full_name: string;
    class_name: string;
  }>;

  const perStudentMap = new Map<
    number,
    { hadir: number; terlambat: number; izin: number; sakit: number; alpa: number; recordedCount: number }
  >();

  // Query attendance_logs in safe batches to avoid SQLite parameter limits for 800+ students
  if (studentsList.length > 0 && periodInfo.effectiveDates.length > 0) {
    const studentIds = studentsList.map((s) => s.student_id);
    const effectiveSet = new Set(periodInfo.effectiveDates);
    const BATCH_SIZE = 400;

    for (let i = 0; i < studentIds.length; i += BATCH_SIZE) {
      const batchIds = studentIds.slice(i, i + BATCH_SIZE);
      const idPlaceholders = batchIds.map(() => '?').join(',');
      const logs = db
        .prepare(
          `SELECT student_id, date, status
           FROM attendance_logs
           WHERE date >= ? AND date <= ? AND student_id IN (${idPlaceholders})`
        )
        .all(startDate, endDate, ...batchIds) as Array<{ student_id: number; date: string; status: string }>;

      for (const log of logs) {
        if (!effectiveSet.has(log.date)) continue;
        let bucket = perStudentMap.get(log.student_id);
        if (!bucket) {
          bucket = { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0, recordedCount: 0 };
          perStudentMap.set(log.student_id, bucket);
        }
        bucket.recordedCount++;
        if (log.status === 'hadir') bucket.hadir++;
        else if (log.status === 'terlambat') bucket.terlambat++;
        else if (log.status === 'izin') bucket.izin++;
        else if (log.status === 'sakit') bucket.sakit++;
        else if (log.status === 'alpa') bucket.alpa++;
      }
    }
  }

  const summary = studentsList.map((stu) => {
    const bucket = perStudentMap.get(stu.student_id);
    const hadir = bucket?.hadir ?? 0;
    const terlambat = bucket?.terlambat ?? 0;
    const izin = bucket?.izin ?? 0;
    const sakit = bucket?.sakit ?? 0;
    const alpa = bucket?.alpa ?? 0;
    const recordedCount = bucket?.recordedCount ?? 0;
    const belumAbsen = Math.max(0, periodInfo.effectiveDays - recordedCount);
    const totalMasuk = hadir + terlambat;
    const percentage =
      periodInfo.effectiveDays > 0 ? Math.round((totalMasuk / periodInfo.effectiveDays) * 100) : 0;

    return {
      ...stu,
      effective_days: periodInfo.effectiveDays,
      hadir,
      terlambat,
      izin,
      sakit,
      alpa,
      belum_absen: belumAbsen,
      total_masuk: totalMasuk,
      percentage,
    };
  });

  return {
    startDate,
    endDate,
    effectiveDays: periodInfo.effectiveDays,
    holidayDays: periodInfo.holidayDays,
    totalCalendarDays: periodInfo.totalCalendarDays,
    summary,
    pagination: paging
      ? buildPaginationMeta(paging.page, paging.limit, totalStudents)
      : buildPaginationMeta(1, Math.max(1, totalStudents), totalStudents),
  };
}

apiRouter.get('/attendance/summary', requireAuth, (req, res) => {
  const { date: today } = getJakartaDateTime();
  const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : today;
  const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : today;
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const isPrintAll = req.query.printAll === '1';
  const paging = isPrintAll ? undefined : parsePagination(req, 10, 100);

  res.json(buildStudentAttendanceSummary(startDate, endDate, classId, search, paging));
});

apiRouter.get('/attendance/export', requireAuth, (req, res) => {
  const { date: today } = getJakartaDateTime();
  const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : today;
  const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : today;
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const mode = req.query.mode === 'summary' ? 'summary' : 'logs';

  if (mode === 'summary') {
    const result = buildStudentAttendanceSummary(startDate, endDate, classId, search);
    const headers = [
      'NISN',
      'Nama Siswa',
      'Kelas',
      'Hari Efektif',
      'Hadir Tepat Waktu',
      'Terlambat',
      'Total Masuk',
      'Izin',
      'Sakit',
      'Alpa',
      'Belum Absen',
      'Persentase Kehadiran (%)',
    ];
    const lines = [headers.map(csvSafeCell).join(',')];

    for (const row of result.summary) {
      lines.push(
        [
          row.nisn,
          row.full_name,
          row.class_name,
          row.effective_days,
          row.hadir,
          row.terlambat,
          row.total_masuk,
          row.izin,
          row.sakit,
          row.alpa,
          row.belum_absen,
          `${row.percentage}%`,
        ]
          .map(csvSafeCell)
          .join(',')
      );
    }

    const csvContent = '\uFEFF' + lines.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rekap-total-siswa-${startDate}-sd-${endDate}.csv"`);
    res.send(csvContent);
    return;
  }

  let query = `
    SELECT a.date, s.nisn, s.full_name, COALESCE(c.class_name, '-') AS class_name,
           COALESCE(s.rfid_uid, '-') AS rfid_uid,
           COALESCE(a.check_in_time, '-') AS check_in_time,
           COALESCE(a.check_out_time, '-') AS check_out_time,
           a.status, a.notes
    FROM attendance_logs a
    JOIN students s ON s.id = a.student_id
    LEFT JOIN classes c ON c.id = s.class_id
    WHERE a.date >= ? AND a.date <= ?
  `;
  const params: Array<string | number> = [startDate, endDate];

  if (classId) {
    query += ' AND s.class_id = ?';
    params.push(classId);
  }
  if (status) {
    query += ' AND a.status = ?';
    params.push(status);
  }
  if (search) {
    query += ' AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ?)';
    const pat = `%${search}%`;
    params.push(pat, pat);
  }
  query += ' ORDER BY a.date DESC, c.class_name ASC, s.full_name ASC';

  const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  const checkInLimit = getCheckInLimitSetting();

  const headers = ['Tanggal', 'NISN', 'Nama Siswa', 'Kelas', 'RFID UID', 'Jam Masuk', 'Jam Pulang', 'Status', 'Keterangan'];
  const lines = [headers.map(csvSafeCell).join(',')];

  for (const row of rows) {
    const statusStr = String(row.status || '');
    const checkInStr = typeof row.check_in_time === 'string' && row.check_in_time !== '-' ? row.check_in_time : null;
    const lateInfo = statusStr === 'terlambat' ? computeLateDetail(checkInStr, checkInLimit) : null;
    const statusDisplay =
      statusStr === 'terlambat' && lateInfo
        ? `TERLAMBAT (${lateInfo.lateDetail})`
        : statusStr.toUpperCase();
    const notesDisplay = buildAttendanceNotesWithLate(
      String(row.notes || ''),
      statusStr,
      lateInfo?.lateDetail ?? null
    );
    lines.push(
      [
        row.date,
        row.nisn,
        row.full_name,
        row.class_name,
        row.rfid_uid,
        row.check_in_time,
        row.check_out_time,
        statusDisplay,
        notesDisplay,
      ]
        .map(csvSafeCell)
        .join(',')
    );
  }

  const csvContent = '\uFEFF' + lines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rekap-absensi-${startDate}-sd-${endDate}.csv"`);
  res.send(csvContent);
});

function buildStudentReportFilters(query: Request['query']) {
  const classId = query.classId ? Number(query.classId) : null;
  const status = typeof query.status === 'string' ? query.status.trim().toLowerCase() : '';
  const passwordStatus = typeof query.passwordStatus === 'string' ? query.passwordStatus.trim().toLowerCase() : '';
  const search = typeof query.search === 'string' ? query.search.trim().toLowerCase() : '';

  let whereClause = 'WHERE 1=1';
  const params: Array<string | number> = [];

  if (classId && Number.isInteger(classId) && classId > 0) {
    whereClause += ' AND s.class_id = ?';
    params.push(classId);
  }

  if (status === 'active') {
    whereClause += ' AND s.is_active = 1';
  } else if (status === 'inactive') {
    whereClause += ' AND s.is_active = 0';
  }

  if (passwordStatus === 'default') {
    whereClause += ' AND s.password_hash IS NULL';
  } else if (passwordStatus === 'custom') {
    whereClause += ' AND s.password_hash IS NOT NULL';
  }

  if (search) {
    whereClause +=
      " AND (LOWER(s.full_name) LIKE ? OR LOWER(s.nisn) LIKE ? OR LOWER(COALESCE(s.username, '')) LIKE ? OR LOWER(COALESCE(s.rfid_uid, '')) LIKE ?)";
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  return { whereClause, params, classId, status, passwordStatus, search };
}

apiRouter.get('/reports/students', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  enforceExpiredPasswordDeadlinesWithSync();
  const { whereClause, params } = buildStudentReportFilters(req.query);
  const isPrintAll = req.query.printAll === '1';
  const { page, limit, offset } = isPrintAll
    ? { page: 1, limit: 3000, offset: 0 }
    : parsePagination(req, 15, 100);

  const statsRow = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN s.is_active = 1 THEN 1 ELSE 0 END) AS active_count,
              SUM(CASE WHEN s.is_active = 0 THEN 1 ELSE 0 END) AS inactive_count,
              SUM(CASE WHEN s.password_hash IS NULL THEN 1 ELSE 0 END) AS default_pw_count,
              SUM(CASE WHEN s.password_hash IS NOT NULL THEN 1 ELSE 0 END) AS custom_pw_count,
              SUM(CASE WHEN s.rfid_uid IS NOT NULL AND s.rfid_uid != '' THEN 1 ELSE 0 END) AS rfid_count
       FROM students s
       ${whereClause}`
    )
    .get(...params) as {
    total: number;
    active_count: number | null;
    inactive_count: number | null;
    default_pw_count: number | null;
    custom_pw_count: number | null;
    rfid_count: number | null;
  };

  const total = statsRow.total || 0;

  const rawRows = db
    .prepare(
      `SELECT s.id, s.nisn,
              COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
              s.full_name, s.gender, s.class_id,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              s.rfid_uid, s.parent_phone, s.is_active,
              CASE WHEN s.password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_custom_password,
              CASE WHEN s.pending_password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_pending_password,
              s.password_verified_at
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY COALESCE(c.class_name, 'ZZZ') ASC, s.full_name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<{
    id: number;
    nisn: string;
    username: string;
    full_name: string;
    gender: 'L' | 'P';
    class_id: number | null;
    class_name: string;
    rfid_uid: string | null;
    parent_phone: string;
    is_active: number;
    has_custom_password: number;
    has_pending_password: number;
    password_verified_at: string | null;
  }>;

  const students = rawRows.map((row) => {
    const isCustom = Number(row.has_custom_password) === 1;
    return {
      id: row.id,
      nisn: row.nisn,
      username: String(row.username || row.nisn),
      full_name: row.full_name,
      gender: row.gender === 'P' ? ('P' as const) : ('L' as const),
      class_id: row.class_id,
      class_name: row.class_name,
      rfid_uid: row.rfid_uid,
      parent_phone: row.parent_phone || '',
      is_active: Number(row.is_active) === 1,
      has_custom_password: isCustom,
      has_pending_password: Number(row.has_pending_password) === 1,
      password_verified_at: row.password_verified_at,
      password_type: isCustom ? ('custom_encrypted' as const) : ('default_nisn' as const),
      account_password: isCustom ? null : row.nisn,
    };
  });

  res.json({
    stats: {
      total,
      activeCount: Number(statsRow.active_count || 0),
      inactiveCount: Number(statsRow.inactive_count || 0),
      defaultPasswordCount: Number(statsRow.default_pw_count || 0),
      customPasswordCount: Number(statsRow.custom_pw_count || 0),
      registeredRfidCount: Number(statsRow.rfid_count || 0),
    },
    students,
    pagination: buildPaginationMeta(page, limit, total),
  });
});

apiRouter.post('/reports/students/reset-passwords', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawIds = Array.isArray(req.body?.studentIds) ? req.body.studentIds : null;
  const classId = req.body?.classId ? Number(req.body.classId) : null;
  const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : '';

  let updated = 0;

  if (rawIds && rawIds.length > 0) {
    const ids = Array.from(
      new Set<number>(
        rawIds
          .map((v: unknown) => Number(v))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      )
    );
    if (ids.length === 0 || ids.length > 1000) {
      res.status(400).json({ error: 'Daftar ID siswa tidak valid.' });
      return;
    }

    const placeholders = ids.map(() => '?').join(',');
    const info = db
      .prepare(
        `UPDATE students
         SET password_hash = NULL,
             pending_password_hash = NULL,
             pending_password_requested_at = NULL,
             password_verified_at = NULL,
             first_login_at = NULL,
             synced_to_supabase = 0
         WHERE id IN (${placeholders}) AND (password_hash IS NOT NULL OR pending_password_hash IS NOT NULL OR first_login_at IS NOT NULL)`
      )
      .run(...ids);
    updated = Number(info.changes || 0);
  } else {
    let whereClause = 'WHERE (password_hash IS NOT NULL OR pending_password_hash IS NOT NULL OR first_login_at IS NOT NULL)';
    const params: Array<string | number> = [];

    if (classId && Number.isInteger(classId) && classId > 0) {
      whereClause += ' AND class_id = ?';
      params.push(classId);
    }
    if (status === 'active') {
      whereClause += ' AND is_active = 1';
    } else if (status === 'inactive') {
      whereClause += ' AND is_active = 0';
    }

    const info = db
      .prepare(
        `UPDATE students
         SET password_hash = NULL,
             pending_password_hash = NULL,
             pending_password_requested_at = NULL,
             password_verified_at = NULL,
             first_login_at = NULL,
             synced_to_supabase = 0
         ${whereClause}`
      )
      .run(...params);
    updated = Number(info.changes || 0);
  }

  if (updated > 0) {
    await pushPendingLocalChangesToSupabase().catch(() => {});
  }

  res.json({
    resetCount: updated,
    message:
      updated > 0
        ? `${updated} akun siswa berhasil direset ke password default (NISN) dan siap dicetak.`
        : 'Seluruh akun siswa pada filter ini sudah menggunakan password default (NISN).',
  });
});

apiRouter.get('/reports/students/export', requireAuth, requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { whereClause, params } = buildStudentReportFilters(req.query);
  const includeCredentials = req.query.includeCredentials !== '0';

  const rows = db
    .prepare(
      `SELECT s.nisn,
              COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
              s.full_name, s.gender,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name,
              COALESCE(s.rfid_uid, '-') AS rfid_uid,
              COALESCE(s.parent_phone, '') AS parent_phone,
              s.is_active,
              CASE WHEN s.password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_custom_password
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       ${whereClause}
       ORDER BY COALESCE(c.class_name, 'ZZZ') ASC, s.full_name ASC`
    )
    .all(...params) as Array<{
    nisn: string;
    username: string;
    full_name: string;
    gender: string;
    class_name: string;
    rfid_uid: string;
    parent_phone: string;
    is_active: number;
    has_custom_password: number;
  }>;

  const headers = [
    'No',
    'NISN',
    'Nama Lengkap',
    'Jenis Kelamin',
    'Kelas',
    'Nomor RFID',
    'No. Telepon Orang Tua',
    'Status Akun',
    ...(includeCredentials ? ['Username Login', 'Password Login', 'Keterangan Password'] : []),
  ];

  const lines = [headers.map(csvSafeCell).join(',')];

  rows.forEach((row, index) => {
    const isCustom = Number(row.has_custom_password) === 1;
    const baseCols = [
      index + 1,
      row.nisn,
      row.full_name,
      row.gender === 'P' ? 'Perempuan' : 'Laki-laki',
      row.class_name,
      row.rfid_uid || '-',
      row.parent_phone || '-',
      Number(row.is_active) === 1 ? 'Aktif' : 'Nonaktif',
    ];
    const credCols = includeCredentials
      ? [
          row.username || row.nisn,
          isCustom ? 'Password Kustom (Terenkripsi)' : row.nisn,
          isCustom ? 'Password Kustom' : 'Default (NISN)',
        ]
      : [];
    lines.push([...baseCols, ...credCols].map(csvSafeCell).join(','));
  });

  const { date } = getJakartaDateTime();
  const csvContent = '\uFEFF' + lines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="laporan-data-siswa-${includeCredentials ? 'dan-akun-' : ''}${date}.csv"`
  );
  res.send(csvContent);
});

// ==========================================
// 6. ANALITIK & GRAFIK (SINGLE GROUPED QUERY)
// ==========================================
apiRouter.get('/analytics', requireAuth, (_req, res) => {
  const dateKeys: string[] = [];
  const dayMap = new Map<
    string,
    { date: string; hadir: number; terlambat: number; izin: number; sakit: number; alpa: number }
  >();

  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const dateStr = getJakartaDateTime(d).date;
    dateKeys.push(dateStr);
    dayMap.set(dateStr, { date: dateStr, hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 });
  }

  const startDate = dateKeys[0];
  const endDate = dateKeys[dateKeys.length - 1];

  // Single SQL query instead of 7 separate per-day queries
  const trendRows = db
    .prepare(
      `SELECT date, status, COUNT(*) AS count
       FROM attendance_logs
       WHERE date >= ? AND date <= ?
       GROUP BY date, status`
    )
    .all(startDate, endDate) as Array<{ date: string; status: string; count: number }>;

  for (const row of trendRows) {
    const entry = dayMap.get(row.date);
    if (entry && row.status in entry) {
      entry[row.status as keyof typeof entry] = row.count as never;
    }
  }

  const days = dateKeys.map((k) => dayMap.get(k)!);

  const classBreakdown = db
    .prepare(
      `SELECT c.id, c.class_name,
              COUNT(DISTINCT s.id) AS total_students,
              SUM(CASE WHEN a.status = 'hadir' THEN 1 ELSE 0 END) AS hadir_count,
              SUM(CASE WHEN a.status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat_count,
              SUM(CASE WHEN a.status IN ('izin', 'sakit') THEN 1 ELSE 0 END) AS izin_sakit_count,
              SUM(CASE WHEN a.status = 'alpa' THEN 1 ELSE 0 END) AS alpa_count
       FROM classes c
       LEFT JOIN students s ON s.class_id = c.id
       LEFT JOIN attendance_logs a ON a.student_id = s.id AND a.date >= ?
       GROUP BY c.id
       ORDER BY c.class_name ASC`
    )
    .all(startDate);

  res.json({ dailyTrend: days, classBreakdown });
});

// ==========================================
// 7. DATA USER (ADMIN ONLY, PAGINATED)
// ==========================================
apiRouter.get('/users', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const { page, limit, offset } = parsePagination(req, 10, 100);

  let whereClause = 'WHERE 1=1';
  const params: Array<string | number> = [];
  if (search) {
    whereClause += ' AND (LOWER(name) LIKE ? OR LOWER(email) LIKE ?)';
    const pat = `%${search}%`;
    params.push(pat, pat);
  }

  const total = (
    db.prepare(`SELECT COUNT(*) AS count FROM users ${whereClause}`).get(...params) as { count: number }
  ).count;

  const users = db
    .prepare(
      `SELECT id, name, email, role, COALESCE(phone, '') AS phone, created_at
       FROM users
       ${whereClause}
       ORDER BY role ASC, name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  res.json({
    users,
    pagination: buildPaginationMeta(page, limit, total),
  });
});

function parseStaffRole(raw: unknown): StaffRole {
  if (raw === 'admin' || raw === 'piket') return raw;
  return 'teacher';
}

function sanitizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^\d+\-\s]/g, '').trim().slice(0, 24);
}

apiRouter.post('/users', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = parseStaffRole(req.body?.role);
  const phone = sanitizePhone(req.body?.phone);

  if (!name || !email || password.length < 6) {
    res.status(400).json({ error: 'Nama, username / email, dan password minimal 6 karakter wajib diisi.' });
    return;
  }

  try {
    const result = db
      .prepare('INSERT INTO users (name, email, password_hash, role, phone, synced_to_supabase) VALUES (?, ?, ?, ?, ?, 0)')
      .run(name, email, hashPassword(password), role, phone);
    const newUserId = Number(result.lastInsertRowid);
    await syncUserToSupabase(newUserId).catch(() => {});
    res.status(201).json({ id: newUserId, name, email, role, phone });
  } catch {
    res.status(409).json({ error: 'Username atau email sudah terdaftar.' });
  }
});

apiRouter.put('/users/:id', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = parseStaffRole(req.body?.role);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const phone = sanitizePhone(req.body?.phone);

  if (!Number.isInteger(id) || id <= 0 || !name || !email) {
    res.status(400).json({ error: 'Nama dan username / email wajib diisi.' });
    return;
  }

  const targetUser = db.prepare('SELECT id, email, role FROM users WHERE id = ?').get(id) as
    | { id: number; email: string; role: StaffRole }
    | undefined;
  if (!targetUser) {
    res.status(404).json({ error: 'User tidak ditemukan.' });
    return;
  }

  // Prevent demoting the last remaining Administrator account
  if (targetUser.role === 'admin' && role !== 'admin') {
    const adminCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get() as { cnt: number }
    ).cnt;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Minimal harus tersisa satu akun Administrator aktif.' });
      return;
    }
  }

  try {
    if (password.length > 0) {
      if (password.length < 6) {
        res.status(400).json({ error: 'Password baru minimal 6 karakter.' });
        return;
      }
      db.prepare('UPDATE users SET name = ?, email = ?, role = ?, phone = ?, password_hash = ?, synced_to_supabase = 0 WHERE id = ?').run(
        name,
        email,
        role,
        phone,
        hashPassword(password),
        id
      );
    } else {
      db.prepare('UPDATE users SET name = ?, email = ?, role = ?, phone = ?, synced_to_supabase = 0 WHERE id = ?').run(
        name,
        email,
        role,
        phone,
        id
      );
    }
    await syncUserToSupabase(id, targetUser.email).catch(() => {});
    res.json({ id, name, email, role, phone });
  } catch {
    res.status(409).json({ error: 'Email bentrok dengan user lain.' });
  }
});

apiRouter.delete('/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID user tidak valid.' });
    return;
  }
  if (req.user?.id === id) {
    res.status(400).json({ error: 'Tidak dapat menghapus akun yang sedang login.' });
    return;
  }
  const prev = db.prepare('SELECT email FROM users WHERE id = ?').get(id) as { email: string } | undefined;
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  if (prev?.email) {
    await deleteUserFromSupabase(prev.email).catch(() => {});
  }
  res.json({ deleted: true });
});

// ==========================================
// 8. PENGATURAN ABSENSI & KELOLA MENU
// ==========================================
apiRouter.get('/settings', requireAuth, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  const settings = db
    .prepare(
      'SELECT school_name, school_address, created_by, check_in_limit, check_out_start, student_idle_timeout_minutes, password_change_deadline_hours FROM settings WHERE id = 1'
    )
    .get() as {
    school_name: string;
    school_address: string;
    created_by: string;
    check_in_limit: string;
    check_out_start: string;
    student_idle_timeout_minutes: number;
    password_change_deadline_hours: number;
  };
  const schoolDays = getSchoolDays();
  const holidays = db
    .prepare('SELECT id, date, name, category FROM holidays ORDER BY date ASC')
    .all();

  if (req.user?.role === 'admin') {
    const tokenInfo = getActiveDeviceToken();
    res.json({
      ...settings,
      school_days: schoolDays,
      holidays,
      device_token: tokenInfo.token,
      token_from_env: tokenInfo.fromEnv,
    });
    return;
  }
  res.json({ ...settings, school_days: schoolDays, holidays });
});

apiRouter.put('/settings', requireAuth, requireAdmin, async (req, res) => {
  const existing = db
    .prepare(
      'SELECT school_address, created_by, student_idle_timeout_minutes, password_change_deadline_hours FROM settings WHERE id = 1'
    )
    .get() as
    | {
        school_address?: string;
        created_by?: string;
        student_idle_timeout_minutes?: number;
        password_change_deadline_hours?: number;
      }
    | undefined;

  const schoolName = typeof req.body?.school_name === 'string' ? req.body.school_name.trim() : '';
  const schoolAddress =
    typeof req.body?.school_address === 'string'
      ? req.body.school_address.trim()
      : existing?.school_address || 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258';
  const createdBy =
    typeof req.body?.created_by === 'string'
      ? req.body.created_by.trim()
      : existing?.created_by || 'Tim IT Sekolah';
  const checkInLimit = typeof req.body?.check_in_limit === 'string' ? req.body.check_in_limit.trim() : '';
  const checkOutStart = typeof req.body?.check_out_start === 'string' ? req.body.check_out_start.trim() : '';
  const rawSchoolDays = Array.isArray(req.body?.school_days)
    ? req.body.school_days.filter((d: unknown): d is number => typeof d === 'number' && d >= 0 && d <= 6)
    : getSchoolDays();
  const rawIdle = req.body?.student_idle_timeout_minutes;
  const studentIdleTimeoutMinutes =
    typeof rawIdle === 'number' && Number.isFinite(rawIdle)
      ? rawIdle <= 0
        ? 0
        : Math.min(180, Math.max(1, Math.round(rawIdle)))
      : typeof existing?.student_idle_timeout_minutes === 'number'
        ? existing.student_idle_timeout_minutes
        : 15;
  const rawPwDeadline = req.body?.password_change_deadline_hours;
  const passwordChangeDeadlineHours =
    typeof rawPwDeadline === 'number' && Number.isFinite(rawPwDeadline)
      ? rawPwDeadline <= 0
        ? 0
        : Math.min(720, Math.max(1, Math.round(rawPwDeadline)))
      : typeof existing?.password_change_deadline_hours === 'number'
        ? existing.password_change_deadline_hours
        : 48;

  const timePattern = /^\d{2}:\d{2}$/;
  if (!schoolName || !timePattern.test(checkInLimit) || !timePattern.test(checkOutStart)) {
    res.status(400).json({ error: 'Format jam harus HH:MM (misal 07:15) dan nama sekolah wajib diisi.' });
    return;
  }
  if (schoolName.length > 120 || schoolAddress.length > 300 || createdBy.length > 120) {
    res.status(400).json({ error: 'Panjang nama sekolah, alamat, atau footer melebihi batas karakter.' });
    return;
  }

  db.prepare(
    'UPDATE settings SET school_name = ?, school_address = ?, created_by = ?, check_in_limit = ?, check_out_start = ?, school_days = ?, student_idle_timeout_minutes = ?, password_change_deadline_hours = ?, synced_to_supabase = 0 WHERE id = 1'
  ).run(
    schoolName,
    schoolAddress,
    createdBy || 'Tim IT Sekolah',
    checkInLimit,
    checkOutStart,
    JSON.stringify(rawSchoolDays),
    studentIdleTimeoutMinutes,
    passwordChangeDeadlineHours
  );

  invalidateScheduleCache();
  await syncSettingsToSupabase().catch(() => {});

  res.json({
    school_name: schoolName,
    school_address: schoolAddress,
    created_by: createdBy || 'Tim IT Sekolah',
    check_in_limit: checkInLimit,
    check_out_start: checkOutStart,
    school_days: rawSchoolDays,
    student_idle_timeout_minutes: studentIdleTimeoutMinutes,
    password_change_deadline_hours: passwordChangeDeadlineHours,
  });
});

apiRouter.post('/holidays', requireAuth, requireAdmin, async (req, res) => {
  const date = typeof req.body?.date === 'string' ? req.body.date.trim() : '';
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const category = ['nasional', 'sekolah', 'dapodik'].includes(req.body?.category)
    ? String(req.body.category)
    : 'dapodik';

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) {
    res.status(400).json({ error: 'Tanggal (YYYY-MM-DD) dan nama hari libur wajib diisi.' });
    return;
  }

  try {
    const result = db
      .prepare('INSERT INTO holidays (date, name, category, synced_to_supabase) VALUES (?, ?, ?, 0)')
      .run(date, name, category);
    const newHolId = Number(result.lastInsertRowid);
    await syncHolidayToSupabase(newHolId).catch(() => {});
    res.status(201).json({ id: newHolId, date, name, category });
  } catch {
    res.status(409).json({ error: 'Tanggal libur ini sudah terdaftar.' });
  }
});

apiRouter.delete('/holidays/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID hari libur tidak valid.' });
    return;
  }
  const prev = db.prepare('SELECT date FROM holidays WHERE id = ?').get(id) as { date: string } | undefined;
  db.prepare('DELETE FROM holidays WHERE id = ?').run(id);
  if (prev?.date) {
    await deleteHolidayFromSupabase(prev.date).catch(() => {});
  }
  res.json({ deleted: true });
});

apiRouter.post('/settings/rotate-token', requireAuth, requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const newToken = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE settings SET device_token = ? WHERE id = 1').run(newToken);
  const tokenInfo = getActiveDeviceToken();
  res.json({ device_token: tokenInfo.token, token_from_env: tokenInfo.fromEnv });
});

apiRouter.get('/menu', requireAuth, (_req, res) => {
  const row = db.prepare('SELECT menu_config FROM settings WHERE id = 1').get() as
    | { menu_config: string }
    | undefined;
  let items: MenuItemConfig[] = DEFAULT_MENU_CONFIG;
  if (row?.menu_config) {
    try {
      items = JSON.parse(row.menu_config) as MenuItemConfig[];
    } catch {
      items = DEFAULT_MENU_CONFIG;
    }
  }
  res.json({ items: items.sort((a, b) => a.order - b.order) });
});

apiRouter.put('/menu', requireAuth, requireAdmin, (req, res) => {
  const items = Array.isArray(req.body?.items) ? (req.body.items as MenuItemConfig[]) : null;
  if (!items || items.length === 0) {
    res.status(400).json({ error: 'Konfigurasi menu tidak valid.' });
    return;
  }

  const validStaffRoles: StaffRole[] = ['admin', 'piket', 'teacher'];
  const sanitized = items.map((item, idx) => ({
    id: String(item.id),
    label: String(item.label || item.id).trim().slice(0, 40),
    icon: String(item.icon || 'LayoutGrid'),
    visible: Boolean(item.visible),
    order: idx + 1,
    roles: Array.isArray(item.roles)
      ? item.roles.filter((r): r is StaffRole => validStaffRoles.includes(r as StaffRole))
      : (['admin', 'piket', 'teacher'] as StaffRole[]),
  }));

  db.prepare('UPDATE settings SET menu_config = ? WHERE id = 1').run(JSON.stringify(sanitized));
  res.json({ items: sanitized });
});

// ======================== ANNOUNCEMENTS (ADMIN CRUD) ========================

const VALID_ANNOUNCEMENT_CATEGORIES = ['umum', 'penting', 'akademik', 'kegiatan'] as const;
type AnnouncementCategory = (typeof VALID_ANNOUNCEMENT_CATEGORIES)[number];

function parseAnnouncementCategory(raw: unknown): AnnouncementCategory {
  if (typeof raw === 'string' && (VALID_ANNOUNCEMENT_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as AnnouncementCategory;
  }
  return 'umum';
}

apiRouter.get('/announcements', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  await syncFromSupabaseToLocal({ throttleMs: 12_000 }).catch(() => {});
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (status === 'active') {
    clauses.push('is_active = 1');
  } else if (status === 'inactive') {
    clauses.push('is_active = 0');
  }

  if (search) {
    clauses.push('(LOWER(title) LIKE ? OR LOWER(content) LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, title, content, category, is_active, created_by_name, created_at, updated_at
       FROM announcements
       ${whereSql}
       ORDER BY is_active DESC, updated_at DESC, id DESC`
    )
    .all(...params) as Array<{
    id: number;
    title: string;
    content: string;
    category: AnnouncementCategory;
    is_active: number;
    created_by_name: string;
    created_at: string;
    updated_at: string;
  }>;

  const summaryRow = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN is_active = 1 AND category = 'penting' THEN 1 ELSE 0 END) AS important,
         SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS hidden
       FROM announcements`
    )
    .get() as {
    total: number;
    active: number | null;
    important: number | null;
    hidden: number | null;
  };

  res.json({
    items: rows.map((row) => ({
      ...row,
      is_active: row.is_active === 1,
    })),
    summary: {
      total: Number(summaryRow?.total ?? 0),
      active: Number(summaryRow?.active ?? 0),
      important: Number(summaryRow?.important ?? 0),
      hidden: Number(summaryRow?.hidden ?? 0),
    },
  });
});

apiRouter.post('/announcements', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  const category = parseAnnouncementCategory(req.body?.category);
  const isActive = req.body?.is_active === false ? 0 : 1;

  if (title.length < 3 || title.length > 140) {
    res.status(400).json({ error: 'Judul pengumuman wajib 3 sampai 140 karakter.' });
    return;
  }
  if (content.length < 5 || content.length > 1500) {
    res.status(400).json({ error: 'Isi pengumuman wajib 5 sampai 1500 karakter.' });
    return;
  }

  const nowInfo = getJakartaDateTime();
  const nowStamp = `${nowInfo.date} ${nowInfo.time}`;
  const authorId = req.user?.id ?? null;
  const authorName = req.user?.name || 'Administrator';

  const result = db
    .prepare(
      `INSERT INTO announcements (title, content, category, is_active, created_by, created_by_name, created_at, updated_at, synced_to_supabase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(title, content, category, isActive, authorId, authorName, nowStamp, nowStamp);

  const newAnnouncementId = Number(result.lastInsertRowid);
  await syncAnnouncementToSupabase(newAnnouncementId);

  const created = db
    .prepare(
      `SELECT id, title, content, category, is_active, created_by_name, created_at, updated_at
       FROM announcements
       WHERE id = ?`
    )
    .get(newAnnouncementId) as {
    id: number;
    title: string;
    content: string;
    category: AnnouncementCategory;
    is_active: number;
    created_by_name: string;
    created_at: string;
    updated_at: string;
  };

  res.status(201).json({
    item: {
      ...created,
      is_active: created.is_active === 1,
    },
  });
});

apiRouter.put('/announcements/:id', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID pengumuman tidak valid.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM announcements WHERE id = ?').get(id) as { id: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Pengumuman tidak ditemukan.' });
    return;
  }

  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  const category = parseAnnouncementCategory(req.body?.category);
  const isActive = req.body?.is_active === false ? 0 : 1;

  if (title.length < 3 || title.length > 140) {
    res.status(400).json({ error: 'Judul pengumuman wajib 3 sampai 140 karakter.' });
    return;
  }
  if (content.length < 5 || content.length > 1500) {
    res.status(400).json({ error: 'Isi pengumuman wajib 5 sampai 1500 karakter.' });
    return;
  }

  const nowInfo = getJakartaDateTime();
  const nowStamp = `${nowInfo.date} ${nowInfo.time}`;

  db.prepare(
    `UPDATE announcements
     SET title = ?, content = ?, category = ?, is_active = ?, updated_at = ?, synced_to_supabase = 0
     WHERE id = ?`
  ).run(title, content, category, isActive, nowStamp, id);

  await syncAnnouncementToSupabase(id);

  const updated = db
    .prepare(
      `SELECT id, title, content, category, is_active, created_by_name, created_at, updated_at
       FROM announcements
       WHERE id = ?`
    )
    .get(id) as {
    id: number;
    title: string;
    content: string;
    category: AnnouncementCategory;
    is_active: number;
    created_by_name: string;
    created_at: string;
    updated_at: string;
  };

  res.json({
    item: {
      ...updated,
      is_active: updated.is_active === 1,
    },
  });
});

apiRouter.delete('/announcements/:id', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID pengumuman tidak valid.' });
    return;
  }

  const result = db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Pengumuman tidak ditemukan.' });
    return;
  }

  await deleteAnnouncementFromSupabase(id);
  res.json({ deleted: true });
});
