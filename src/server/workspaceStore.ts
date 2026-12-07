import fs from 'fs';
import path from 'path';
import type { ExtractionEngine, PipelineState, ThreadDataset } from '../pipeline/types.ts';

export interface PersistedWorkspaceSnapshot {
  version: number;
  activeThreadId: string | null;
  engine: ExtractionEngine;
  autoSyncRelate: boolean;
  revisions: Record<string, number>;
  threads: Record<string, ThreadDataset>;
  pipelineStates: Record<string, PipelineState>;
  updatedAt: string;
}

const LEGACY_SEED_IDS = new Set(['incident-response', 'clinical-trial', 'ma-diligence']);

const DEFAULT_SNAPSHOT: PersistedWorkspaceSnapshot = {
  version: 1,
  activeThreadId: null,
  engine: 'local',
  autoSyncRelate: true,
  revisions: {},
  threads: {},
  pipelineStates: {},
  updatedAt: new Date(0).toISOString(),
};

export class WorkspaceStore {
  private readonly dataDir: string;
  private readonly filePath: string;
  private snapshot: PersistedWorkspaceSnapshot;

  constructor(
    dataDir = process.env.ONTOTHREAD_DATA_DIR
      ? path.resolve(process.env.ONTOTHREAD_DATA_DIR)
      : path.resolve(process.cwd(), '.ontothread-data')
  ) {
    this.dataDir = dataDir;
    this.filePath = path.join(this.dataDir, 'workspaces.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.snapshot = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedWorkspaceSnapshot {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { ...DEFAULT_SNAPSHOT, revisions: {}, threads: {}, pipelineStates: {} };
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceSnapshot>;

      const rawThreads =
        parsed.threads && typeof parsed.threads === 'object' ? { ...parsed.threads } : {};
      const rawStates =
        parsed.pipelineStates && typeof parsed.pipelineStates === 'object'
          ? { ...parsed.pipelineStates }
          : {};
      const rawRevisions =
        parsed.revisions && typeof parsed.revisions === 'object' ? { ...parsed.revisions } : {};

      let pruned = false;
      for (const fakeId of LEGACY_SEED_IDS) {
        if (fakeId in rawThreads) {
          delete rawThreads[fakeId];
          pruned = true;
        }
        if (fakeId in rawStates) {
          delete rawStates[fakeId];
          pruned = true;
        }
        if (fakeId in rawRevisions) {
          delete rawRevisions[fakeId];
          pruned = true;
        }
      }

      const activeId =
        typeof parsed.activeThreadId === 'string' && !LEGACY_SEED_IDS.has(parsed.activeThreadId)
          ? parsed.activeThreadId
          : null;

      const loaded: PersistedWorkspaceSnapshot = {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        activeThreadId: activeId,
        engine: parsed.engine === 'gemini' ? 'gemini' : 'local',
        autoSyncRelate: typeof parsed.autoSyncRelate === 'boolean' ? parsed.autoSyncRelate : true,
        revisions: rawRevisions,
        threads: rawThreads,
        pipelineStates: rawStates,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };

      if (pruned) {
        this.snapshot = loaded;
        this.flushToDisk();
      }
      return loaded;
    } catch {
      return { ...DEFAULT_SNAPSHOT, revisions: {}, threads: {}, pipelineStates: {} };
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.snapshot.updatedAt = new Date().toISOString();
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.snapshot, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getSnapshot(): PersistedWorkspaceSnapshot {
    return {
      ...this.snapshot,
      revisions: { ...this.snapshot.revisions },
      threads: { ...this.snapshot.threads },
      pipelineStates: { ...this.snapshot.pipelineStates },
    };
  }

  saveWorkspace(params: {
    threadId: string;
    thread?: ThreadDataset;
    state: PipelineState;
    activeThreadId?: string;
    engine?: ExtractionEngine;
    autoSyncRelate?: boolean;
  }): { snapshot: PersistedWorkspaceSnapshot; revision: number } {
    const cleanId = params.threadId.trim();
    if (!cleanId) {
      throw new Error('threadId is required.');
    }
    if (params.thread) {
      this.snapshot.threads[cleanId] = params.thread;
    }
    this.snapshot.pipelineStates[cleanId] = params.state;
    const nextRevision = (this.snapshot.revisions[cleanId] ?? 0) + 1;
    this.snapshot.revisions[cleanId] = nextRevision;

    if (params.activeThreadId) {
      this.snapshot.activeThreadId = params.activeThreadId;
    }
    if (params.engine === 'gemini' || params.engine === 'local') {
      this.snapshot.engine = params.engine;
    }
    if (typeof params.autoSyncRelate === 'boolean') {
      this.snapshot.autoSyncRelate = params.autoSyncRelate;
    }
    this.flushToDisk();
    return { snapshot: this.getSnapshot(), revision: nextRevision };
  }

  savePreferences(params: {
    activeThreadId?: string | null;
    engine?: ExtractionEngine;
    autoSyncRelate?: boolean;
  }): PersistedWorkspaceSnapshot {
    if (params.activeThreadId === null) {
      this.snapshot.activeThreadId = null;
    } else if (typeof params.activeThreadId === 'string' && params.activeThreadId.trim()) {
      this.snapshot.activeThreadId = params.activeThreadId.trim();
    }
    if (params.engine === 'gemini' || params.engine === 'local') {
      this.snapshot.engine = params.engine;
    }
    if (typeof params.autoSyncRelate === 'boolean') {
      this.snapshot.autoSyncRelate = params.autoSyncRelate;
    }
    this.flushToDisk();
    return this.getSnapshot();
  }

  deleteWorkspace(threadId: string): { deleted: boolean; snapshot: PersistedWorkspaceSnapshot } {
    const cleanId = threadId.trim();
    const existed =
      Boolean(this.snapshot.threads[cleanId]) || Boolean(this.snapshot.pipelineStates[cleanId]);
    delete this.snapshot.threads[cleanId];
    delete this.snapshot.pipelineStates[cleanId];
    delete this.snapshot.revisions[cleanId];
    if (this.snapshot.activeThreadId === cleanId) {
      const remainingIds = Object.keys(this.snapshot.threads);
      this.snapshot.activeThreadId = remainingIds[0] ?? null;
    }
    if (existed) {
      this.flushToDisk();
    }
    return { deleted: existed, snapshot: this.getSnapshot() };
  }
}
