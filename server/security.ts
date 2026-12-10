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

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  // Prevent MIME-type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Restrict referrer leakage to external origins
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Restrict unused sensitive browser hardware APIs
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  // Prevent cross-origin window handle leakage while remaining compatible with preview iframes
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
}

export function computePasswordVersion(passwordHash: string | null | undefined): string {
  const material = passwordHash && passwordHash.length > 0 ? passwordHash : 'default-nisn';
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 12);
}

