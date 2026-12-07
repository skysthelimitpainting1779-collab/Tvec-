import type http from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ExtractionEngine, PipelineState, ThreadDataset } from '../pipeline/types.ts';
import type { RelateSyncResponse } from './relateService.ts';
import type { PersistedWorkspaceSnapshot } from './workspaceStore.ts';

export type SyncBroadcastEvent =
  | {
      type: 'workspace:init';
      snapshot: PersistedWorkspaceSnapshot;
    }
  | {
      type: 'workspace:updated';
      threadId: string;
      thread?: ThreadDataset;
      state: PipelineState;
      activeThreadId: string | null;
      engine: ExtractionEngine;
      autoSyncRelate: boolean;
      revision: number;
      relateSync?: RelateSyncResponse | null;
      originClientId?: string;
    }
  | {
      type: 'workspace:deleted';
      threadId: string;
      activeThreadId: string | null;
      originClientId?: string;
    }
  | {
      type: 'workspace:prefs';
      activeThreadId: string | null;
      engine: ExtractionEngine;
      autoSyncRelate: boolean;
      relateSync?: RelateSyncResponse | null;
      originClientId?: string;
    }
  | {
      type: 'relate:synced';
      syncResult: RelateSyncResponse;
    }
  | {
      type: 'atlas:updated';
      workspaceId: string;
      virtualClockSeq: number;
      originClientId?: string;
    };

export class SyncHub {
  private readonly wss: WebSocketServer;
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(
    httpServer: http.Server,
    snapshotProvider: () => PersistedWorkspaceSnapshot
  ) {
    this.wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (request, socket, head) => {
      const reqUrl = request.url ?? '';
      const pathname = reqUrl.split('?')[0];
      if (pathname !== '/ws/sync') {
        return;
      }

      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.wss.emit('connection', ws, request);
      });
    });

    this.wss.on('connection', (ws: WebSocket) => {
      const socketState = ws as WebSocket & { isAlive?: boolean };
      socketState.isAlive = true;

      ws.on('pong', () => {
        socketState.isAlive = true;
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string };
          if (msg?.type === 'sync:request') {
            this.sendToSocket(ws, {
              type: 'workspace:init',
              snapshot: snapshotProvider(),
            });
          } else if (msg?.type === 'ping') {
            this.sendToSocket(ws, { type: 'pong' });
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      this.sendToSocket(ws, {
        type: 'workspace:init',
        snapshot: snapshotProvider(),
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.wss.clients) {
        const socketState = client as WebSocket & { isAlive?: boolean };
        if (socketState.isAlive === false) {
          client.terminate();
          continue;
        }
        socketState.isAlive = false;
        if (client.readyState === WebSocket.OPEN) {
          client.ping();
        }
      }
    }, 25000);
    this.heartbeatTimer.unref();
  }

  private sendToSocket(ws: WebSocket, payload: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore transient socket send failures
    }
  }

  broadcast(event: SyncBroadcastEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(serialized);
        } catch {
          // Ignore failed send on closing socket
        }
      }
    }
  }

  getClientCount(): number {
    return this.wss.clients.size;
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    for (const client of this.wss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore close error
      }
    }
    this.wss.close();
  }
}
