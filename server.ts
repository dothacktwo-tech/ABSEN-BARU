import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer } from 'ws';
import { verifySessionToken } from './server/auth.ts';
import {
  closeDatabaseSafely,
  findAndDeactivateExpiredPasswordStudents,
  runMigrationsAndSeed,
} from './server/db.ts';
import { apiRouter } from './server/routes/api.ts';
import { rfidRouter } from './server/routes/rfid.ts';
import {
  apiGlobalLimiter,
  corsAndOriginGuardMiddleware,
  isTrustedRequestOrigin,
  securityHeadersMiddleware,
  sensitivePathBlockerMiddleware,
} from './server/security.ts';
import {
  pushPendingLocalChangesToSupabase,
  syncFromSupabaseToLocal,
  syncStudentToSupabase,
} from './server/supabase.ts';
import { registerWebSocketServer } from './server/ws.ts';

// Lightweight built-in gzip compression middleware to save server & API bandwidth
function gzipApiMiddleware(req: Request, res: Response, next: NextFunction): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip')) {
    next();
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const serialized = JSON.stringify(body);
    if (serialized.length < 1024) {
      return originalJson(body);
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.vary('Accept-Encoding');
    const compressed = zlib.gzipSync(serialized, { level: 6 });
    res.setHeader('Content-Length', String(compressed.length));
    res.end(compressed);
    return res;
  }) as Response['json'];

  next();
}

function resolveTrustProxySetting(): number | boolean {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return 1;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 0 && num <= 5 ? num : 1;
}

function mountStaticProductionFrontend(app: express.Express, distDir: string): void {
  app.use(
    express.static(distDir, {
      dotfiles: 'deny',
      maxAge: '7d',
      etag: true,
      setHeaders(res, filePath) {
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

async function startServer(): Promise<void> {
  runMigrationsAndSeed();

  await Promise.race([
    syncFromSupabaseToLocal({ force: true }),
    new Promise((resolve) => setTimeout(resolve, 6000)),
  ]).catch((err) => {
    console.error('Initial Supabase hydration warning:', err instanceof Error ? err.message : 'sync error');
  });

  const app = express();
  const rawPort = process.env.PORT?.trim() || '3000';
  const isNumericPort = /^\d+$/.test(rawPort);
  const port: number | string = isNumericPort ? Number(rawPort) : rawPort;
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDistBuild = fs.existsSync(path.join(distDir, 'index.html'));
  const isDevLifecycle =
    process.env.npm_lifecycle_event === 'dev' || process.env.NODE_ENV === 'development';
  const isProduction =
    process.env.NODE_ENV === 'production' || (!isDevLifecycle && hasDistBuild);

  if (isProduction && process.env.NODE_ENV !== 'production') {
    process.env.NODE_ENV = 'production';
  }

  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxySetting());
  app.use(sensitivePathBlockerMiddleware);
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '1mb' }));

  // Protect API endpoints with strict origin/CORS guard, global rate limiting, and gzip compression
  app.use('/api', corsAndOriginGuardMiddleware);
  app.use('/api', apiGlobalLimiter);
  app.use('/api', gzipApiMiddleware);

  // Mount API routes
  app.use('/api/rfid', rfidRouter);
  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  const server = http.createServer(app);

  // Handle WebSocket upgrades strictly on /ws with Origin verification to prevent CSWSH
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  registerWebSocketServer(wss);

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const host =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim()
          : req.headers.host;

      if (reqUrl.pathname === '/ws' && isTrustedRequestOrigin(origin, host)) {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
        return;
      }
    } catch {
      // ignore invalid URLs
    }
    socket.destroy();
  });

  const heartbeatTimers = new WeakMap<import('ws').WebSocket, NodeJS.Timeout>();

  wss.on('connection', (socket, req) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const mode = reqUrl.searchParams.get('mode');
      const token = reqUrl.searchParams.get('token') || '';
      const user = verifySessionToken(token);
      if (!user || user.role === 'student') {
        socket.close(1008, 'Unauthorized');
        return;
      }
      if (mode === 'kiosk' && user.role !== 'admin' && user.role !== 'piket') {
        socket.close(1008, 'Forbidden');
        return;
      }

      let isAlive = true;
      socket.on('pong', () => {
        isAlive = true;
      });
      socket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { type?: string };
          if (msg?.type === 'ping') {
            isAlive = true;
            socket.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
        } catch {
          // ignore non-JSON messages
        }
      });

      const timer = setInterval(() => {
        if (!isAlive) {
          clearInterval(timer);
          socket.terminate();
          return;
        }
        isAlive = false;
        try {
          socket.ping();
        } catch {
          clearInterval(timer);
        }
      }, 25_000);
      heartbeatTimers.set(socket, timer);

      socket.on('close', () => {
        const activeTimer = heartbeatTimers.get(socket);
        if (activeTimer) {
          clearInterval(activeTimer);
          heartbeatTimers.delete(socket);
        }
      });

      socket.send(JSON.stringify({ type: 'ws:connected', payload: { user: user.name, role: user.role } }));
    } catch {
      socket.close(1008, 'Unauthorized');
    }
  });

  if (!isProduction) {
    try {
      // Serve a lightweight no-WebSocket /@vite/client stub because HMR is disabled in this environment.
      // This preserves Vite CSS style injection while preventing @vite/client WebSocket errors on port 24678.
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) { return url; }
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay {}
`);
      });

      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
          watch: null,
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (viteErr) {
      if (hasDistBuild) {
        mountStaticProductionFrontend(app, distDir);
      } else {
        throw viteErr;
      }
    }
  } else {
    mountStaticProductionFrontend(app, distDir);
  }

  // Centralized error handler: prevent stack trace & internal detail leaks in production
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const isJsonSyntaxError =
      err instanceof SyntaxError && 'status' in err && Number((err as { status?: number }).status) === 400;
    if (isJsonSyntaxError) {
      res.status(400).json({ error: 'Format data JSON permintaan tidak valid.' });
      return;
    }
    const statusCode =
      typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status?: number }).status)
        : 500;
    const safeStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    if (safeStatus >= 500) {
      console.error('[Server Error]', err instanceof Error ? err.message : 'Unexpected server error');
    }
    res.status(safeStatus).json({
      error: safeStatus === 413 ? 'Ukuran data permintaan melebihi batas maksimum.' : 'Terjadi kesalahan pada server.',
    });
  });

  const sweepExpiredPasswords = () => {
    try {
      const deactivated = findAndDeactivateExpiredPasswordStudents({ force: true });
      for (const id of deactivated) {
        void syncStudentToSupabase(id);
      }
    } catch (err) {
      console.error('Password expiry sweep error:', err instanceof Error ? err.message : 'sweep error');
    }
  };
  sweepExpiredPasswords();
  const expiryTimer = setInterval(sweepExpiredPasswords, 60_000);
  expiryTimer.unref();

  const supabaseBgSyncTimer = setInterval(() => {
    void pushPendingLocalChangesToSupabase()
      .then(() => syncFromSupabaseToLocal({ throttleMs: 55_000 }))
      .catch(() => {});
  }, 60_000);
  supabaseBgSyncTimer.unref();

  const onListening = () => {
    const addr = typeof port === 'number' ? `http://0.0.0.0:${port}` : String(port);
    console.log(
      `SiAbsen RFID server listening on ${addr} (${isProduction ? 'production' : 'development'})`
    );
  };

  if (typeof port === 'number') {
    server.listen(port, '0.0.0.0', onListening);
  } else {
    server.listen(port, onListening);
  }

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Menerima sinyal ${signal}, menutup koneksi & database dengan aman...`);
    clearInterval(expiryTimer);
    clearInterval(supabaseBgSyncTimer);
    wss.clients.forEach((client) => {
      try {
        client.close(1001, 'Server restarting');
      } catch {
        // ignore
      }
    });
    server.close(() => {
      closeDatabaseSafely();
      process.exit(0);
    });
    const forceTimer = setTimeout(() => {
      closeDatabaseSafely();
      process.exit(0);
    }, 5000);
    forceTimer.unref();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason instanceof Error ? reason.message : 'Unexpected async error');
});

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : err);
  closeDatabaseSafely();
  process.exit(1);
});
