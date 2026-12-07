import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiApp } from './src/server/createApp.ts';
import { RelateManager } from './src/server/relateService.ts';
import { SyncHub } from './src/server/syncHub.ts';
import { WorkspaceStore } from './src/server/workspaceStore.ts';
import { AtlasBackend } from './src/atlas/atlasStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);

async function startServer() {
  const relateManager = new RelateManager();
  const workspaceStore = new WorkspaceStore();
  const atlasBackend = await AtlasBackend.create();
  let syncHub: SyncHub | null = null;

  const app = createApiApp({
    relateManager,
    workspaceStore,
    atlasBackend,
    onWorkspaceEvent: (event) => {
      syncHub?.broadcast(event);
    },
  });

  const httpServer = http.createServer(app);
  syncHub = new SyncHub(httpServer, () => workspaceStore.getSnapshot());

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR !== 'true' ? { server: httpServer } : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; flushing Relate & SurrealDB ATLAS stores and closing HTTP server...`);
    syncHub?.close();
    relateManager.checkpointAll();
    void atlasBackend.close().catch(() => undefined);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OntoThread server listening on http://0.0.0.0:${PORT} (${process.env.NODE_ENV ?? 'development'})`);
  });
}

startServer();
