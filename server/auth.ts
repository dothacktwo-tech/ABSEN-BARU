import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { DATA_DIR, db } from './db.ts';
import { computePasswordVersion } from './security.ts';

function resolveSessionSecret(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    return fromEnv;
  }

  // In serverless environments (such as Vercel), derive a consistent HMAC secret
  // from project-level environment variables if SESSION_SECRET is not explicitly set,
  // so tokens remain valid across warm/cold serverless function instances.
  const projectSeed =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim() ||
    process.env.VITE_SUPABASE_URL?.trim() ||
    process.env.SUPABASE_URL?.trim() ||
    '';
  if (projectSeed.length >= 12) {
    return crypto
      .createHmac('sha256', projectSeed)
      .update('siabsen-rfid-session-secret-v1')
      .digest('hex');
  }

  const secretFile = path.join(DATA_DIR, '.session_secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = resolveSessionSecret();

export type StaffRole = 'admin' | 'teacher' | 'piket';
export type AuthRole = StaffRole | 'student';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: AuthRole;
  nisn?: string;
  username?: string;
  class_id?: number | null;
  class_name?: string;
  gender?: 'L' | 'P';
  rfid_uid?: string | null;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

interface TokenPayload {
  uid: number;
  email?: string;
  nisn?: string;
  role: AuthRole;
  pv: string;
  iat: number;
  exp?: number | null;
}

function base64UrlEncode(data: string | Buffer): string {
  return Buffer.from(data)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(str: string): string {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function signSessionToken(
  user: Pick<AuthUser, 'id' | 'role'> & Partial<Pick<AuthUser, 'email' | 'nisn'>>
): string {
  let pv = 'default';
  let resolvedEmail = user.email || '';
  let resolvedNisn = user.nisn || '';

  if (user.role === 'student') {
    const row = db
      .prepare('SELECT nisn, password_hash FROM students WHERE id = ?')
      .get(user.id) as { nisn: string; password_hash: string | null } | undefined;
    pv = computePasswordVersion(row?.password_hash);
    if (row?.nisn) {
      resolvedNisn = row.nisn;
    }
  } else {
    const row = db
      .prepare('SELECT email, password_hash FROM users WHERE id = ?')
      .get(user.id) as { email: string; password_hash: string } | undefined;
    pv = computePasswordVersion(row?.password_hash);
    if (row?.email) {
      resolvedEmail = row.email;
    }
  }

  const payload: TokenPayload = {
    uid: user.id,
    email: resolvedEmail || undefined,
    nisn: resolvedNisn || undefined,
    role: user.role,
    pv,
    iat: Date.now(),
    exp: null,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest();
  return `${encodedPayload}.${base64UrlEncode(signature)}`;
}

export function verifySessionToken(token: string): AuthUser | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, encodedSig] = parts;
    if (!encodedPayload || !encodedSig) return null;

    const expectedSig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(encodedPayload)
      .digest();
    const expectedB64 = base64UrlEncode(expectedSig);

    const sigBuf = Buffer.from(encodedSig);
    const expectedBuf = Buffer.from(expectedB64);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const parsed = JSON.parse(base64UrlDecode(encodedPayload)) as TokenPayload;
    if (!parsed.uid) {
      return null;
    }
    if (typeof parsed.exp === 'number' && parsed.exp > 0 && parsed.exp < Date.now()) {
      return null;
    }

    if (parsed.role === 'student') {
      const lookupNisn = parsed.nisn || parsed.email || '';
      const stu = db
        .prepare(
          `SELECT s.id, s.nisn, COALESCE(NULLIF(s.username, ''), s.nisn) AS username,
                  s.full_name, s.gender, s.class_id, s.rfid_uid, s.password_hash,
                  COALESCE(c.class_name, 'Belum Ada Kelas') AS class_name
           FROM students s
           LEFT JOIN classes c ON c.id = s.class_id
           WHERE (s.id = ? OR (? != '' AND s.nisn = ?)) AND s.is_active = 1
           ORDER BY CASE WHEN (? != '' AND s.nisn = ?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(parsed.uid, lookupNisn, lookupNisn, lookupNisn, lookupNisn) as
        | {
            id: number;
            nisn: string;
            username: string;
            full_name: string;
            gender: 'L' | 'P';
            class_id: number | null;
            rfid_uid: string | null;
            password_hash: string | null;
            class_name: string;
          }
        | undefined;

      if (!stu) return null;
      if (parsed.pv && parsed.pv !== computePasswordVersion(stu.password_hash)) {
        return null;
      }
      return {
        id: stu.id,
        name: stu.full_name,
        email: stu.nisn,
        role: 'student',
        nisn: stu.nisn,
        username: stu.username,
        class_id: stu.class_id,
        class_name: stu.class_name,
        gender: stu.gender === 'P' ? 'P' : 'L',
        rfid_uid: stu.rfid_uid,
      };
    }

    const lookupEmail = (parsed.email || '').trim().toLowerCase();
    const row = db
      .prepare(
        `SELECT id, name, email, role, password_hash
         FROM users
         WHERE id = ? OR (? != '' AND LOWER(email) = ?)
         ORDER BY CASE WHEN (? != '' AND LOWER(email) = ?) THEN 0 ELSE 1 END
         LIMIT 1`
      )
      .get(parsed.uid, lookupEmail, lookupEmail, lookupEmail, lookupEmail) as
      | (AuthUser & { password_hash: string })
      | undefined;

    if (!row) return null;
    if (parsed.pv && parsed.pv !== computePasswordVersion(row.password_hash)) {
      return null;
    }

    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
    };
  } catch {
    return null;
  }
}

function extractBearerUser(req: Request): AuthUser | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return verifySessionToken(token);
}

export function requireAnyAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const user = extractBearerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesi tidak valid atau kedaluwarsa. Silakan login kembali.' });
    return;
  }
  req.user = user;
  next();
}

// Staff-only middleware (Admin & Teacher). Strictly rejects Student tokens so student sessions cannot access school-wide data.
export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const user = extractBearerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesi tidak ditemukan atau kedaluwarsa. Silakan login terlebih dahulu.' });
    return;
  }
  if (user.role === 'student') {
    res.status(403).json({ error: 'Akses ditolak. Akun siswa hanya dapat mengakses portal kehadiran pribadi.' });
    return;
  }
  req.user = user;
  next();
}

// Student-only middleware for /api/student/* endpoints.
export function requireStudent(req: AuthRequest, res: Response, next: NextFunction): void {
  const user = extractBearerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesi siswa tidak valid atau kedaluwarsa. Silakan login kembali.' });
    return;
  }
  if (user.role !== 'student') {
    res.status(403).json({ error: 'Endpoint ini khusus untuk akun siswa.' });
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Akses ditolak. Hanya Administrator yang dapat melakukan tindakan ini.' });
    return;
  }
  next();
}

export function requireRoles(...allowedRoles: StaffRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (req.user.role === 'student' || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: 'Akses ditolak. Peran akun Anda hanya memiliki izin baca pada fitur ini.',
      });
      return;
    }
    next();
  };
}
