import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitBucket>();
const MAX_BUCKETS = 10000;

function pruneExpiredBuckets(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function checkRateLimit(
  namespace: string,
  key: string,
  maxAttempts: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  pruneExpiredBuckets(now);

  const bucketKey = `${namespace}:${key}`;
  const existing = buckets.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= maxAttempts) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function resetRateLimit(namespace: string, key: string): void {
  buckets.delete(`${namespace}:${key}`);
}

export function createRateLimitMiddleware(options: {
  namespace: string;
  maxAttempts: number;
  windowMs: number;
  message: string;
  keyFn?: (req: Request) => string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = options.keyFn ? options.keyFn(req) : getClientIp(req);
    const verdict = checkRateLimit(options.namespace, key, options.maxAttempts, options.windowMs);
    if (!verdict.allowed) {
      res.setHeader('Retry-After', String(verdict.retryAfterSec));
      res.status(429).json({
        error: `${options.message} Coba lagi dalam ${verdict.retryAfterSec} detik.`,
      });
      return;
    }
    next();
  };
}

function parseAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const origins = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // ignore malformed origin entries
    }
  }
  return origins;
}

const ALLOWED_ORIGINS = parseAllowedOrigins();

export function isTrustedRequestOrigin(originHeader: string | undefined, hostHeader: string | undefined): boolean {
  if (!originHeader) return true;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }
  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  if (ALLOWED_ORIGINS.has(normalizedOrigin)) {
    return true;
  }
  const normalizedHost = (hostHeader || '').trim().toLowerCase();
  if (normalizedHost && parsedOrigin.host.toLowerCase() === normalizedHost) {
    return true;
  }
  return false;
}

export function sensitivePathBlockerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const reqPath = (req.path || '/').toLowerCase();
  const isBlocked =
    reqPath.startsWith('/.env') ||
    reqPath.startsWith('/.git') ||
    reqPath.startsWith('/.aistudio') ||
    reqPath.startsWith('/data/') ||
    reqPath === '/data' ||
    reqPath.startsWith('/server/') ||
    reqPath === '/server' ||
    reqPath === '/server.ts' ||
    reqPath === '/schema.sql' ||
    reqPath === '/schema.production-rls.sql' ||
    reqPath === '/package.json' ||
    reqPath === '/package-lock.json' ||
    reqPath === '/bun.lock' ||
    reqPath.endsWith('.db') ||
    reqPath.endsWith('.db-wal') ||
    reqPath.endsWith('.db-shm') ||
    reqPath.endsWith('.sqlite');

  if (isBlocked) {
    res.status(404).end();
    return;
  }
  next();
}

export function corsAndOriginGuardMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : req.headers.host;

  if (origin) {
    if (!isTrustedRequestOrigin(origin, forwardedHost)) {
      res.status(403).json({ error: 'Origin permintaan tidak diizinkan.' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match');
    res.setHeader('Access-Control-Max-Age', '600');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const isProduction = process.env.NODE_ENV === 'production';
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';

  // Prevent MIME-type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Restrict referrer leakage to external origins
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Restrict unused sensitive browser hardware APIs
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  // Disable DNS prefetch leakage
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  // Enforce HTTPS via HSTS when served over TLS in production (Hostinger SSL)
  if (isProduction && isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Apply Content Security Policy in production to mitigate XSS & unauthorized exfiltration
  if (isProduction) {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob:",
        "connect-src 'self' https://*.supabase.co wss://*.supabase.co ws: wss:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; ')
    );
  }
  next();
}

export const apiGlobalLimiter = createRateLimitMiddleware({
  namespace: 'api-global',
  maxAttempts: 300,
  windowMs: 60 * 1000,
  message: 'Terlalu banyak permintaan API dari alamat IP Anda.',
});

export function computePasswordVersion(passwordHash: string | null | undefined): string {
  const material = passwordHash && passwordHash.length > 0 ? passwordHash : 'default-nisn';
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 12);
}

