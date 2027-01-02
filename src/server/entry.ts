import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { loadServerConfig, validateProductionConfig } from './config.ts';

function resolveListenPort(fallbackPort: number): number {
  const idx = process.argv.findIndex(arg => arg === '--port' || arg === '-p');
  if (idx >= 0 && process.argv[idx + 1]) {
    const parsed = Number.parseInt(process.argv[idx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackPort;
}

async function startServer() {
  const config = loadServerConfig();
  const validation = validateProductionConfig(config);
  for (const w of validation.warnings) {
    console.warn(`[config][warning] ${w}`);
  }
  if (!validation.ok) {
    for (const e of validation.errors) {
      console.error(`[config][fatal] ${e}`);
    }
    throw new Error(`Invalid production configuration (${validation.errors.length} error(s)).`);
  }
  const port = resolveListenPort(config.port);

  const rootApp = express();
  rootApp.disable('x-powered-by');
  const server = http.createServer(rootApp);
  const disableHmr = process.env.DISABLE_HMR === 'true';

  const state: {
    app: express.Express | null;
    initError: unknown;
    resources: {
      app: express.Express;
      db: { close(): Promise<void> };
      schedulerHandle: { stop(): void };
      vite: { close(): Promise<void>; middlewares: any } | null;
    } | null;
  } = {
    app: null,
    initError: null,
    resources: null,
  };

  const initPromise = (async () => {
    const [
      viteMod,
      { createServerDatabase },
      { createApiExpressApp },
      { startScheduler },
    ] = await Promise.all([
      !config.isProduction ? import('vite') : Promise.resolve(null),
      import('./db.ts'),
      import('./app.ts'),
      import('./scheduler.ts'),
    ]);

    const [db, vite] = await Promise.all([
      createServerDatabase(config, {
        inMemory: false,
        // Demo/seed data must never be created in production.
        seedDemo: !config.isProduction,
      }),
      viteMod
        ? viteMod.createServer({
            plugins: disableHmr
              ? [
                  {
                    name: 'disable-vite-client-ws-when-hmr-off',
                    enforce: 'post' as const,
                    transform(code, id) {
                      if (id.endsWith('/vite/dist/client/client.mjs')) {
                        return code.replace(
                          'transport.connect(createHMRHandler(handleMessage));',
                          '/* HMR disabled: skip WebSocket connect */'
                        );
                      }
                    },
                  },
                ]
              : [],
            server: {
              middlewareMode: true,
              ws: disableHmr ? false : { server },
              hmr: !disableHmr,
              ...(disableHmr ? { watch: null } : {}),
            },
            appType: 'spa',
          })
        : Promise.resolve(null),
    ]);

    const { bootstrapPlatformSuperAdmin } = await import('./services/subscriptionService.ts');
    const bootstrapResult = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx));
    if (bootstrapResult.bootstrapped) {
      console.log(`[subscription] Initial Platform Super Administrator bootstrapped (userId=${bootstrapResult.userId}).`);
    }

    const app = createApiExpressApp(db);
    const schedulerHandle = startScheduler(db);

    if (vite) {
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      const mimeTypes: Record<string, string> = {
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.html': 'text/html; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.json': 'application/json; charset=utf-8',
        '.wasm': 'application/wasm',
      };
      const setCacheHeader = (res: express.Response, filePath: string) => {
        const rel = path.relative(distDir, filePath).replace(/\\/g, '/');
        if (rel === 'index.html' || rel.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (rel.startsWith('assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      };

      app.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return next();
        }
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        const wantsBr = /\bbr\b/i.test(acceptEncoding);
        const wantsGz = /\bgzip\b/i.test(acceptEncoding);
        if (!wantsBr && !wantsGz) {
          return next();
        }

        let cleanPath: string;
        try {
          cleanPath = decodeURIComponent(req.path);
        } catch {
          return next();
        }
        if (cleanPath.endsWith('/')) {
          cleanPath = `${cleanPath}index.html`;
        }
        const candidate = path.resolve(distDir, `.${cleanPath}`);
        if (!candidate.startsWith(`${distDir}${path.sep}`)) {
          return next();
        }
        const ext = path.extname(candidate).toLowerCase();
        const contentType = mimeTypes[ext];
        if (!contentType) {
          return next();
        }

        const brPath = `${candidate}.br`;
        const gzPath = `${candidate}.gz`;
        let encodedPath: string | null = null;
        let encoding: 'br' | 'gzip' | null = null;
        if (wantsBr && fs.existsSync(brPath)) {
          encodedPath = brPath;
          encoding = 'br';
        } else if (wantsGz && fs.existsSync(gzPath)) {
          encodedPath = gzPath;
          encoding = 'gzip';
        }
        if (!encodedPath || !encoding) {
          return next();
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Vary', 'Accept-Encoding');
        setCacheHeader(res, candidate);
        return res.sendFile(encodedPath);
      });

      app.use(
        express.static(distDir, {
          setHeaders(res, filePath) {
            setCacheHeader(res, filePath);
          },
        })
      );
      app.get('*', (req, res) => {
        const indexFile = path.join(distDir, 'index.html');
        if (!fs.existsSync(indexFile)) {
          return res.status(404).send('Production build missing. Run npm run build first.');
        }
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Vary', 'Accept-Encoding');
        if (/\bbr\b/i.test(acceptEncoding) && fs.existsSync(`${indexFile}.br`)) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Content-Encoding', 'br');
          return res.sendFile(`${indexFile}.br`);
        }
        if (/\bgzip\b/i.test(acceptEncoding) && fs.existsSync(`${indexFile}.gz`)) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          return res.sendFile(`${indexFile}.gz`);
        }
        return res.sendFile(indexFile);
      });
    }

    state.resources = { app, db, schedulerHandle, vite };
    state.app = app;
    return state.resources;
  })();

  initPromise.catch(err => {
    state.initError = err;
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });

  rootApp.use(async (req, res, next) => {
    const readyApp = state.app;
    if (readyApp) {
      return readyApp(req, res, next);
    }
    if (state.initError) {
      return res.status(503).json({ error: 'Server failed to initialize' });
    }
    try {
      const initialized = await initPromise;
      return initialized.app(req, res, next);
    } catch {
      return res.status(503).json({ error: 'Server failed to initialize' });
    }
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(
      `[PrintFlow Manager] Full-stack server listening on http://0.0.0.0:${port} (${config.nodeEnv})`
    );
  });

  await initPromise;
  console.log(
    `[PrintFlow Manager] Full-stack server ready at http://0.0.0.0:${port} (${config.nodeEnv})`
  );

  let shuttingDown = false;
  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(exitCode), 5000);
    forceTimer.unref?.();
    try {
      server.closeAllConnections?.();
      server.close();
      const res = state.resources || (await initPromise.catch(() => null));
      if (res) {
        res.schedulerHandle.stop();
        await res.db.close().catch(() => undefined);
        if (res.vite) {
          await res.vite.close().catch(() => undefined);
        }
      }
    } finally {
      clearTimeout(forceTimer);
      process.exit(exitCode);
    }
  };
  process.on('SIGINT', () => void shutdown(0));
  process.on('SIGTERM', () => void shutdown(0));

  // Surface fatal runtime errors and close HTTP/DB handles cleanly before exit.
  process.on('unhandledRejection', reason => {
    console.error('[Fatal] Unhandled promise rejection:', reason);
    void shutdown(1);
  });
  process.on('uncaughtException', err => {
    console.error('[Fatal] Uncaught exception:', err);
    void shutdown(1);
  });
}

startServer().catch(err => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
