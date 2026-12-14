import crypto from 'node:crypto';
import { Router } from 'express';
import { requireAuth, requireRoles, type AuthRequest } from '../auth.ts';
import {
  autoVerifyExpiredStudentRequests,
  buildAttendanceNotesWithLate,
  computeLateDetail,
  db,
  findAndDeactivateExpiredPasswordStudents,
  formatStudentPasswordDeadlineLabel,
  getDayStatus,
  getJakartaDateTime,
} from '../db.ts';
import { checkRateLimit, getClientIp, resetRateLimit } from '../security.ts';
import { mirrorAbsensiToSupabase, syncStudentToSupabase } from '../supabase.ts';
import { broadcastEvent } from '../ws.ts';

export const rfidRouter = Router();

interface SettingsRow {
  check_in_limit: string;
  check_out_start: string;
}

interface StudentJoinRow {
  id: number;
  full_name: string;
  class_name: string;
  is_active: number;
  deactivated_reason: string;
}

interface AttendanceLogRow {
  id: number;
  check_in_time: string | null;
  check_out_time: string | null;
  status: string;
  notes: string;
}

function timeToSeconds(hhmmss: string): number {
  const [h = '0', m = '0', s = '0'] = hhmmss.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

function safeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getActiveDeviceToken(): { token: string; fromEnv: boolean } {
  const settings = db.prepare('SELECT device_token FROM settings WHERE id = 1').get() as
    | { device_token: string }
    | undefined;
  return { token: settings?.device_token || '', fromEnv: false };
}

export function processRfidTap(
  rawUid: string,
  options?: { simulate?: boolean }
): {
  httpStatus: number;
  body: Record<string, unknown>;
  pendingSync?: Promise<unknown>;
} {
  const isSimulation = Boolean(options?.simulate);
  const rfidUid = rawUid.trim().toUpperCase();
  const { date, time, hhmm } = getJakartaDateTime();

  if (!rfidUid) {
    return {
      httpStatus: 400,
      body: {
        status: 'error',
        message: 'rfid_uid wajib diisi',
        time,
        simulated: isSimulation,
      },
    };
  }

  const settings = db
    .prepare('SELECT check_in_limit, check_out_start FROM settings WHERE id = 1')
    .get() as unknown as SettingsRow;

  const student = db
    .prepare(
      `SELECT s.id, s.full_name, s.is_active, COALESCE(s.deactivated_reason, '') AS deactivated_reason,
              COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
       FROM students s
       LEFT JOIN classes c ON s.class_id = c.id
       WHERE UPPER(s.rfid_uid) = ?`
    )
    .get(rfidUid) as StudentJoinRow | undefined;

  const dayStatus = getDayStatus(date);
  if (dayStatus.isHoliday) {
    const holidayMsg = `Hari Libur (${dayStatus.reason}) — Tidak perlu absensi`;
    if (!isSimulation) {
      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, ?, ?, ?, 'holiday', 'rejected', 'libur', ?, ?, ?)`
        )
        .run(
          rfidUid,
          student?.id ?? null,
          student?.full_name || 'Sistem Jadwal Dapodik',
          student?.class_name || '-',
          holidayMsg,
          time,
          date
        );

      broadcastEvent({
        type: 'rfid:tap',
        payload: {
          id: Number(inserted.lastInsertRowid),
          rfid_uid: rfidUid,
          student_id: student?.id ?? null,
          student_name: student?.full_name || 'Sistem Jadwal Dapodik',
          class_name: student?.class_name || '-',
          action: 'holiday',
          status: 'rejected',
          attendance_status: 'libur',
          message: holidayMsg,
          tap_time: time,
          tap_date: date,
        },
      });
    }

    return {
      httpStatus: 200,
      body: {
        status: 'holiday',
        action: 'holiday',
        message: holidayMsg,
        student_name: student?.full_name || 'Hari Libur',
        class_name: student?.class_name || '-',
        time,
        attendance_status: 'libur',
        simulated: isSimulation,
      },
    };
  }

  if (!student) {
    if (!isSimulation) {
      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, NULL, ?, ?, 'unknown_card', 'error', 'unknown', 'Kartu tidak terdaftar', ?, ?)`
        )
        .run(rfidUid, 'Kartu Tidak Dikenal', '-', time, date);

      const eventPayload = {
        id: Number(inserted.lastInsertRowid),
        rfid_uid: rfidUid,
        student_name: 'Kartu Tidak Dikenal',
        class_name: '-',
        action: 'unknown_card',
        status: 'error',
        attendance_status: 'unknown',
        message: 'Kartu tidak terdaftar',
        tap_time: time,
        tap_date: date,
      };
      broadcastEvent({ type: 'rfid:tap', payload: eventPayload });
    }

    return {
      httpStatus: 404,
      body: {
        status: 'error',
        action: 'unknown_card',
        message: 'Kartu tidak terdaftar',
        rfid_uid: rfidUid,
        time,
        simulated: isSimulation,
      },
    };
  }

  let expirySyncPromise: Promise<unknown> | undefined;
  if (student && !isSimulation) {
    const autoVerified = autoVerifyExpiredStudentRequests({ studentId: student.id, force: true });
    if (autoVerified.reactivatedIds.includes(student.id)) {
      student.is_active = 1;
      student.deactivated_reason = '';
      expirySyncPromise = syncStudentToSupabase(student.id);
    }
    if (student.is_active === 1) {
      const expiredIds = findAndDeactivateExpiredPasswordStudents({ studentId: student.id, force: true });
      if (expiredIds.length > 0) {
        student.is_active = 0;
        student.deactivated_reason = 'auto_password_expired';
        expirySyncPromise = syncStudentToSupabase(student.id);
      }
    }
  }

  if (student.is_active === 0) {
    const inactiveMsg =
      student.deactivated_reason === 'auto_missed_card'
        ? 'Akun nonaktif (3x kartu ketinggalan). Absensi RFID ditolak — hubungi Admin atau ajukan pengaktifan akun di Portal Siswa.'
        : student.deactivated_reason === 'auto_password_expired'
          ? `Akun nonaktif (melewati batas ${formatStudentPasswordDeadlineLabel()} ganti password awal). Absensi RFID ditolak — hubungi Admin atau ajukan pengaktifan akun di Portal Siswa.`
          : 'Akun siswa berstatus Nonaktif. Absensi RFID ditolak — hubungi Admin atau ajukan pengaktifan akun di Portal Siswa.';
    if (!isSimulation) {
      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, ?, ?, ?, 'inactive_student', 'rejected', 'unknown', ?, ?, ?)`
        )
        .run(rfidUid, student.id, student.full_name, student.class_name, inactiveMsg, time, date);

      broadcastEvent({
        type: 'rfid:tap',
        payload: {
          id: Number(inserted.lastInsertRowid),
          rfid_uid: rfidUid,
          student_id: student.id,
          student_name: student.full_name,
          class_name: student.class_name,
          action: 'inactive_student',
          status: 'rejected',
          attendance_status: 'unknown',
          message: inactiveMsg,
          tap_time: time,
          tap_date: date,
        },
      });
    }

    return {
      httpStatus: 403,
      body: {
        status: 'rejected',
        action: 'inactive_student',
        message: inactiveMsg,
        student_name: student.full_name,
        class_name: student.class_name,
        rfid_uid: rfidUid,
        time,
        simulated: isSimulation,
      },
      pendingSync: expirySyncPromise,
    };
  }

  const existingLog = db
    .prepare(
      "SELECT id, check_in_time, check_out_time, status, COALESCE(notes, '') AS notes FROM attendance_logs WHERE student_id = ? AND date = ?"
    )
    .get(student.id, date) as AttendanceLogRow | undefined;

  if (!existingLog) {
    const attendanceStatus = hhmm <= settings.check_in_limit ? 'hadir' : 'terlambat';
    const lateInfo =
      attendanceStatus === 'terlambat' ? computeLateDetail(time, settings.check_in_limit) : null;
    const lateDetail = lateInfo?.lateDetail ?? null;
    const lateMinutes = lateInfo?.lateMinutes ?? null;
    const message =
      attendanceStatus === 'hadir'
        ? 'Absen masuk tepat waktu'
        : lateDetail
          ? `Absen masuk terlambat (${lateDetail})`
          : 'Absen masuk terlambat';
    const checkInNotes = buildAttendanceNotesWithLate('Absensi RFID', attendanceStatus, lateDetail);

    let mirrorPromise: Promise<unknown> | undefined;
    if (!isSimulation) {
      db.prepare(
        `INSERT INTO attendance_logs (student_id, date, check_in_time, check_out_time, status, notes, synced_to_supabase)
         VALUES (?, ?, ?, NULL, ?, ?, 0)`
      ).run(student.id, date, time, attendanceStatus, checkInNotes);

      mirrorPromise = mirrorAbsensiToSupabase({
        siswa_id: student.id,
        tanggal: date,
        jam_masuk: time,
        jam_pulang: null,
        status: attendanceStatus,
        keterangan: checkInNotes,
      });

      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, ?, ?, ?, 'check_in', 'success', ?, ?, ?, ?)`
        )
        .run(rfidUid, student.id, student.full_name, student.class_name, attendanceStatus, message, time, date);

      broadcastEvent({
        type: 'rfid:tap',
        payload: {
          id: Number(inserted.lastInsertRowid),
          rfid_uid: rfidUid,
          student_id: student.id,
          student_name: student.full_name,
          class_name: student.class_name,
          action: 'check_in',
          status: 'success',
          attendance_status: attendanceStatus,
          message,
          tap_time: time,
          tap_date: date,
          late_minutes: lateMinutes,
          late_detail: lateDetail,
        },
      });
    }

    return {
      httpStatus: 200,
      body: {
        status: 'success',
        action: 'check_in',
        message,
        student_name: student.full_name,
        class_name: student.class_name,
        time,
        attendance_status: attendanceStatus,
        late_minutes: lateMinutes,
        late_detail: lateDetail,
        simulated: isSimulation,
      },
      pendingSync: mirrorPromise,
    };
  }

  // Cooldown check: < 5 minutes (300 seconds) from last recorded tap
  const lastTapTime = existingLog.check_out_time || existingLog.check_in_time;
  if (lastTapTime) {
    const diffSeconds = Math.abs(timeToSeconds(time) - timeToSeconds(lastTapTime));
    if (diffSeconds < 300) {
      if (!isSimulation) {
        const inserted = db
          .prepare(
            `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
             VALUES (?, ?, ?, ?, 'cooldown', 'rejected', ?, 'Sudah absen', ?, ?)`
          )
          .run(rfidUid, student.id, student.full_name, student.class_name, existingLog.status, time, date);

        broadcastEvent({
          type: 'rfid:tap',
          payload: {
            id: Number(inserted.lastInsertRowid),
            rfid_uid: rfidUid,
            student_id: student.id,
            student_name: student.full_name,
            class_name: student.class_name,
            action: 'cooldown',
            status: 'rejected',
            attendance_status: existingLog.status,
            message: 'Sudah absen',
            tap_time: time,
            tap_date: date,
          },
        });
      }

      return {
        httpStatus: 429,
        body: {
          status: 'rejected',
          action: 'cooldown',
          message: 'Sudah absen',
          student_name: student.full_name,
          class_name: student.class_name,
          time,
          attendance_status: existingLog.status,
          simulated: isSimulation,
        },
      };
    }
  }

  if (existingLog.check_out_time) {
    const msg = 'Sudah absen pulang hari ini';
    if (!isSimulation) {
      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, ?, ?, ?, 'already_out', 'rejected', ?, ?, ?, ?)`
        )
        .run(rfidUid, student.id, student.full_name, student.class_name, existingLog.status, msg, time, date);

      broadcastEvent({
        type: 'rfid:tap',
        payload: {
          id: Number(inserted.lastInsertRowid),
          rfid_uid: rfidUid,
          student_id: student.id,
          student_name: student.full_name,
          class_name: student.class_name,
          action: 'already_out',
          status: 'rejected',
          attendance_status: existingLog.status,
          message: msg,
          tap_time: time,
          tap_date: date,
        },
      });
    }

    return {
      httpStatus: 409,
      body: {
        status: 'rejected',
        action: 'already_out',
        message: msg,
        student_name: student.full_name,
        class_name: student.class_name,
        time,
        attendance_status: existingLog.status,
        simulated: isSimulation,
      },
    };
  }

  if (hhmm >= settings.check_out_start) {
    const msg = 'Absen pulang berhasil';
    const checkInLate =
      existingLog.status === 'terlambat'
        ? computeLateDetail(existingLog.check_in_time, settings.check_in_limit)
        : null;
    const basePreserved =
      existingLog.notes && existingLog.notes.trim() !== '' && existingLog.notes !== 'Tap RFID Reader'
        ? existingLog.notes.trim()
        : 'Absensi RFID';
    const preservedNotes = buildAttendanceNotesWithLate(
      basePreserved,
      existingLog.status,
      checkInLate?.lateDetail ?? null
    );

    let mirrorPromise: Promise<unknown> | undefined;
    if (!isSimulation) {
      db.prepare(
        `UPDATE attendance_logs
         SET check_out_time = ?,
             notes = ?,
             synced_to_supabase = 0,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(time, preservedNotes, existingLog.id);

      mirrorPromise = mirrorAbsensiToSupabase({
        siswa_id: student.id,
        tanggal: date,
        jam_masuk: existingLog.check_in_time,
        jam_pulang: time,
        status: existingLog.status,
        keterangan: preservedNotes,
      });

      const inserted = db
        .prepare(
          `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
           VALUES (?, ?, ?, ?, 'check_out', 'success', ?, ?, ?, ?)`
        )
        .run(rfidUid, student.id, student.full_name, student.class_name, existingLog.status, msg, time, date);

      broadcastEvent({
        type: 'rfid:tap',
        payload: {
          id: Number(inserted.lastInsertRowid),
          rfid_uid: rfidUid,
          student_id: student.id,
          student_name: student.full_name,
          class_name: student.class_name,
          action: 'check_out',
          status: 'success',
          attendance_status: existingLog.status,
          message: msg,
          tap_time: time,
          tap_date: date,
        },
      });
    }

    return {
      httpStatus: 200,
      body: {
        status: 'success',
        action: 'check_out',
        message: msg,
        student_name: student.full_name,
        class_name: student.class_name,
        time,
        attendance_status: existingLog.status,
        simulated: isSimulation,
      },
      pendingSync: mirrorPromise,
    };
  }

  // Checked in > 5 mins ago, but not yet check_out_start
  const waitMsg = `Sudah absen masuk. Jam pulang mulai ${settings.check_out_start}`;
  if (!isSimulation) {
    const inserted = db
      .prepare(
        `INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date)
         VALUES (?, ?, ?, ?, 'before_checkout', 'rejected', ?, ?, ?, ?)`
      )
      .run(rfidUid, student.id, student.full_name, student.class_name, existingLog.status, waitMsg, time, date);

    broadcastEvent({
      type: 'rfid:tap',
      payload: {
        id: Number(inserted.lastInsertRowid),
        rfid_uid: rfidUid,
        student_id: student.id,
        student_name: student.full_name,
        class_name: student.class_name,
        action: 'before_checkout',
        status: 'rejected',
        attendance_status: existingLog.status,
        message: waitMsg,
        tap_time: time,
        tap_date: date,
      },
    });
  }

  return {
    httpStatus: 409,
    body: {
      status: 'rejected',
      action: 'before_checkout',
      message: waitMsg,
      student_name: student.full_name,
      class_name: student.class_name,
      time,
      attendance_status: existingLog.status,
      simulated: isSimulation,
    },
  };
}

// Hardware endpoint for ESP32 / NodeMCU / Raspberry Pi RFID Reader
rfidRouter.post('/tap', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { rfid_uid, device_token } = req.body ?? {};
  const { token: expectedToken } = getActiveDeviceToken();
  const ip = getClientIp(req);

  if (typeof device_token !== 'string' || !safeTokenMatch(device_token.trim(), expectedToken)) {
    const verdict = checkRateLimit('rfid-invalid-token', ip, 25, 10 * 60 * 1000);
    if (!verdict.allowed) {
      res.setHeader('Retry-After', String(verdict.retryAfterSec));
      res.status(429).json({
        status: 'error',
        message: 'Terlalu banyak percobaan token perangkat tidak valid.',
      });
      return;
    }
    res.status(401).json({
      status: 'error',
      message: 'Device token tidak valid',
    });
    return;
  }

  resetRateLimit('rfid-invalid-token', ip);
  const result = processRfidTap(typeof rfid_uid === 'string' ? rfid_uid : '', { simulate: false });
  if (result.pendingSync) {
    await Promise.race([result.pendingSync, new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
  }
  res.status(result.httpStatus).json(result.body);
});

// Authenticated dashboard simulator endpoint (Administrator & Guru Piket only)
// Simulation runs dry-run without inserting into production attendance_logs or tap_events.
rfidRouter.post('/simulate-tap', requireAuth, requireRoles('admin', 'piket'), async (req: AuthRequest, res) => {
  const { rfid_uid } = req.body ?? {};
  const result = processRfidTap(typeof rfid_uid === 'string' ? rfid_uid : '', { simulate: true });
  res.status(result.httpStatus).json(result.body);
});

// Authenticated Kiosk Attendance Terminal endpoint (Administrator & Guru Piket only)
rfidRouter.post('/kiosk-tap', requireAuth, requireRoles('admin', 'piket'), async (req: AuthRequest, res) => {
  const { rfid_uid } = req.body ?? {};
  const result = processRfidTap(typeof rfid_uid === 'string' ? rfid_uid : '');
  if (result.pendingSync) {
    await Promise.race([result.pendingSync, new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
  }
  res.status(result.httpStatus).json(result.body);
});
