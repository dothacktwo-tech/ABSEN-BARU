import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer } from 'ws';
import { verifySessionToken } from './server/auth.js';
import {
  ensureDatabaseEngineReady,
  findAndDeactivateExpiredPasswordStudents,
  runMigrationsAndSeed,
} from './server/db.js';
import { apiRouter } from './server/routes/api.js';
import { rfidRouter } from './server/routes/rfid.js';
import { securityHeadersMiddleware } from './server/security.js';
import {
  pushPendingLocalChangesToSupabase,
  syncFromSupabaseToLocal,
  syncStudentToSupabase,
} from './server/supabase.js';
import { registerWebSocketServer } from './server/ws.js';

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

async function startServer(): Promise<void> {
  await ensureDatabaseEngineReady();
  runMigrationsAndSeed();

  await Promise.race([
    syncFromSupabaseToLocal({ force: true }),
    new Promise((resolve) => setTimeout(resolve, 6000)),
  ]).catch((err) => {
    console.error('Initial Supabase hydration warning:', err);
  });

  const app = express();
  const port = Number(process.env.PORT || 3000);
  const isProduction = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '1mb' }));

  // Compress API responses over 1KB to minimize server bandwidth
  app.use('/api', gzipApiMiddleware);

  // Mount API routes
  app.use('/api/rfid', rfidRouter);
  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  const server = http.createServer(app);

  // Handle WebSocket upgrades strictly on /ws so other paths never trigger spurious WS handshakes
  const wss = new WebSocketServer({ noServer: true });
  registerWebSocketServer(wss);

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      if (reqUrl.pathname === '/ws') {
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
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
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

  const sweepExpiredPasswords = () => {
    try {
      const deactivated = findAndDeactivateExpiredPasswordStudents({ force: true });
      for (const id of deactivated) {
        void syncStudentToSupabase(id);
      }
    } catch (err) {
      console.error('Password expiry sweep error:', err);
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

  server.listen(port, '0.0.0.0', () => {
    console.log(
      `SiAbsen RFID server listening on http://0.0.0.0:${port} (${isProduction ? 'production' : 'development'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
