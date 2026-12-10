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

// --- Server-Side Single-Use Visual CAPTCHA ---
interface CaptchaEntry {
  answer: string;
  expiresAt: number;
}

const captchaStore = new Map<string, CaptchaEntry>();
const CAPTCHA_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CAPTCHAS = 5000;
// Unambiguous uppercase alphanumeric set (excludes 0/O, 1/I/L)
const CAPTCHA_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CAPTCHA_COLORS = ['#0F172A', '#1E3A8A', '#0369A1', '#4338CA', '#0F766E', '#6D28D9'];

function pruneExpiredCaptchas(now: number): void {
  if (captchaStore.size < MAX_CAPTCHAS) return;
  for (const [id, entry] of captchaStore.entries()) {
    if (entry.expiresAt <= now) {
      captchaStore.delete(id);
    }
  }
  // Evict oldest if still above cap
  if (captchaStore.size >= MAX_CAPTCHAS) {
    const excess = captchaStore.size - Math.floor(MAX_CAPTCHAS * 0.8);
    let removed = 0;
    for (const key of captchaStore.keys()) {
      captchaStore.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function buildCaptchaSvgDataUrl(code: string): string {
  const width = 180;
  const height = 52;

  const lines: string[] = [];
  for (let i = 0; i < 4; i++) {
    const x1 = crypto.randomInt(0, 35);
    const y1 = crypto.randomInt(6, height - 6);
    const cx = crypto.randomInt(60, 120);
    const cy = crypto.randomInt(4, height - 4);
    const x2 = crypto.randomInt(width - 35, width);
    const y2 = crypto.randomInt(6, height - 6);
    const stroke = CAPTCHA_COLORS[crypto.randomInt(0, CAPTCHA_COLORS.length)];
    lines.push(
      `<path d="M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-opacity="0.22" stroke-width="1.6"/>`
    );
  }

  const dots: string[] = [];
  for (let i = 0; i < 22; i++) {
    const cx = crypto.randomInt(8, width - 8);
    const cy = crypto.randomInt(6, height - 6);
    const r = (crypto.randomInt(8, 18) / 10).toFixed(1);
    const fill = CAPTCHA_COLORS[crypto.randomInt(0, CAPTCHA_COLORS.length)];
    dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" fill-opacity="0.22"/>`);
  }

  const chars: string[] = [];
  const startX = 24;
  const stepX = 30;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const x = startX + i * stepX + crypto.randomInt(-3, 4);
    const y = 34 + crypto.randomInt(-5, 6);
    const rot = crypto.randomInt(-18, 19);
    const fontSize = crypto.randomInt(24, 29);
    const color = CAPTCHA_COLORS[crypto.randomInt(0, CAPTCHA_COLORS.length)];
    chars.push(
      `<text x="${x}" y="${y}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="${fontSize}" font-weight="800" fill="${color}" transform="rotate(${rot} ${x} ${y})">${ch}</text>`
    );
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#F0F9FF"/><stop offset="50%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#EEF2FF"/></linearGradient></defs>`,
    `<rect width="${width}" height="${height}" rx="10" fill="url(#bg)"/>`,
    ...dots,
    ...lines,
    ...chars,
    `</svg>`,
  ].join('');

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export function createCaptchaChallenge(): {
  captchaId: string;
  imageDataUrl: string;
  expiresInSec: number;
} {
  const now = Date.now();
  pruneExpiredCaptchas(now);

  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CAPTCHA_ALPHABET[crypto.randomInt(0, CAPTCHA_ALPHABET.length)];
  }

  const captchaId = crypto.randomBytes(16).toString('hex');
  captchaStore.set(captchaId, {
    answer: code,
    expiresAt: now + CAPTCHA_TTL_MS,
  });

  return {
    captchaId,
    imageDataUrl: buildCaptchaSvgDataUrl(code),
    expiresInSec: Math.floor(CAPTCHA_TTL_MS / 1000),
  };
}

export function verifyCaptchaChallenge(
  rawId: unknown,
  rawAnswer: unknown
): { valid: boolean; error?: string } {
  const captchaId = typeof rawId === 'string' ? rawId.trim() : '';
  const answer = typeof rawAnswer === 'string' ? rawAnswer.trim().toUpperCase().replace(/\s+/g, '') : '';

  if (!captchaId || !answer) {
    return { valid: false, error: 'Kode captcha wajib diisi.' };
  }

  const entry = captchaStore.get(captchaId);
  // Single-use: consume immediately to prevent replay or brute-force against one challenge
  captchaStore.delete(captchaId);

  if (!entry || entry.expiresAt <= Date.now()) {
    return { valid: false, error: 'Kode captcha sudah kedaluwarsa. Silakan muat ulang captcha.' };
  }

  const a = Buffer.from(answer, 'utf8');
  const b = Buffer.from(entry.answer, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, error: 'Kode captcha tidak sesuai. Silakan coba lagi.' };
  }

  return { valid: true };
}
