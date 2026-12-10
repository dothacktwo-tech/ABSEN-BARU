import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ensureDatabaseEngineReady,
  findAndDeactivateExpiredPasswordStudents,
  runMigrationsAndSeed,
} from './db.js';
import { apiRouter } from './routes/api.js';
import { rfidRouter } from './routes/rfid.js';
import { securityHeadersMiddleware } from './security.js';
import {
  pushPendingLocalChangesToSupabase,
  syncFromSupabaseToLocal,
  syncStudentToSupabase,
} from './supabase.js';

let initialized = false;
let initPromise: Promise<void> | null = null;

async function ensureServerlessInitialized(): Promise<void> {
  await ensureDatabaseEngineReady();
  if (!initialized) {
    if (!initPromise) {
      initPromise = (async () => {
        runMigrationsAndSeed();
        await Promise.race([
          syncFromSupabaseToLocal({ force: true }),
          new Promise((resolve) => setTimeout(resolve, 6000)),
        ]).catch((err) => {
          console.error('Initial Vercel Supabase hydration warning:', err);
        });
        try {
          const deactivated = findAndDeactivateExpiredPasswordStudents({ force: true });
          for (const id of deactivated) {
            await syncStudentToSupabase(id).catch(() => {});
          }
        } catch {
          // ignore expiry sweep error on cold start
        }
        initialized = true;
      })();
    }
    await initPromise;
    return;
  }

  // Keep warm serverless container in sync with Supabase (throttled to at most once every 8s)
  await Promise.race([
    syncFromSupabaseToLocal({ throttleMs: 8_000 }),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]).catch(() => {});
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeadersMiddleware);
app.use(express.json({ limit: '1mb' }));

// Normalize request URL and flush background Supabase syncs before serverless freeze on mutations
app.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    await ensureServerlessInitialized();
  } catch (err) {
    console.error('Serverless initialization error:', err);
  }

  // Ensure URL starts with /api so both "/api/..." and rewritten "/..." paths match
  if (req.url && !req.url.startsWith('/api/') && req.url !== '/api') {
    req.url = req.url.startsWith('/') ? `/api${req.url}` : `/api/${req.url}`;
  }

  const isMutation =
    req.method === 'POST' ||
    req.method === 'PUT' ||
    req.method === 'PATCH' ||
    req.method === 'DELETE';

  if (isMutation) {
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      void (async () => {
        try {
          // Allow synchronous `void sync*ToSupabase(...)` calls in route handlers to start/complete
          await new Promise((resolve) => setTimeout(resolve, 120));
          await Promise.race([
            pushPendingLocalChangesToSupabase(),
            new Promise((resolve) => setTimeout(resolve, 4000)),
          ]);
        } catch {
          // ignore background flush errors
        }
        originalJson(body);
      })();
      return res;
    }) as Response['json'];
  }

  next();
});

app.use('/api/rfid', rfidRouter);
app.use('/rfid', rfidRouter);
app.use('/api', apiRouter);
app.use('/', apiRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
});

export default function handler(req: Request, res: Response): void {
  app(req, res);
}
