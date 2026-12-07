import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Cpu,
  Database,
  FastForward,
  FileSpreadsheet,
  HelpCircle,
  LogOut,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  StepForward,
  Trash2,
} from 'lucide-react';
import { KnowledgeGraphCanvas } from './components/KnowledgeGraphCanvas';
import { RightInspectorPane, type InspectorTab } from './components/RightInspectorPane';
import { SetupGuideModal } from './components/SetupGuideModal';
import { ThreadStreamPane } from './components/ThreadStreamPane';
import { TopBar, type WorkspaceTab } from './components/TopBar';
import { WelcomeSetupView, type SetupHealthStatus } from './components/WelcomeSetupView';
import { useAuth } from './contexts/AuthContext';
import {
  deleteFirestoreThread,
  saveFirestorePreferences,
  saveFirestoreThread,
  subscribeUserWorkspaces,
} from './lib/firestoreSync';
import { runLocalExtraction } from './pipeline/localExtractor';
import {
  applyExtractionBatch,
  applyExtractionDelta,
  createEmptyPipelineState,
  mergeNodesInState,
  reclassifyNodeInState,
  replayPipelineUpTo,
} from './pipeline/ontologyEngine';
import type {
  ExtractionDelta,
  ExtractionEngine,
  PipelineState,
  ThreadDataset,
  ThreadMessage,
} from './pipeline/types';

const AtlasView = lazy(() =>
  import('./components/AtlasView').then((m) => ({ default: m.AtlasView }))
);
const EmbeddingModal = lazy(() =>
  import('./components/EmbeddingModal').then((m) => ({ default: m.EmbeddingModal }))
);
const ExportView = lazy(() =>
  import('./components/ExportView').then((m) => ({ default: m.ExportView }))
);
const GeminiChatDrawer = lazy(() =>
  import('./components/GeminiChatDrawer').then((m) => ({ default: m.GeminiChatDrawer }))
);
const GraphExplorerView = lazy(() =>
  import('./components/GraphExplorerView').then((m) => ({ default: m.GraphExplorerView }))
);
const ImportThreadModal = lazy(() =>
  import('./components/ImportThreadModal').then((m) => ({ default: m.ImportThreadModal }))
);
const OntologySchemaView = lazy(() =>
  import('./components/OntologySchemaView').then((m) => ({ default: m.OntologySchemaView }))
);
const RelateDbModal = lazy(() =>
  import('./components/RelateDbModal').then((m) => ({ default: m.RelateDbModal }))
);

function createInitialPipelineState(thread: ThreadDataset, initialSteps = 2): PipelineState {
  let state = createEmptyPipelineState();
  const count = Math.min(initialSteps, thread.messages.length);
  for (let i = 0; i < count; i++) {
    const msg = thread.messages[i];
    const delta = runLocalExtraction(msg, state);
    state = applyExtractionDelta(state, delta, msg);
  }
  return state;
}

interface WorkspaceApiSnapshot {
  activeThreadId?: string | null;
  engine?: ExtractionEngine;
  autoSyncRelate?: boolean;
  revisions?: Record<string, number>;
  threads?: Record<string, ThreadDataset>;
  pipelineStates?: Record<string, PipelineState>;
}

interface HealthApiResponse {
  geminiConfigured?: boolean;
  spritesConfigured?: boolean;
  relate?: { ready?: boolean };
}

const ViewFallback: React.FC = () => (
  <div className="flex-1 flex items-center justify-center bg-slate-50 text-xs text-slate-500">
    Loading workspace view...
  </div>
);

export default function App() {
  const { user, authReady, isSigningIn, authError, clearAuthError, signInWithGoogle, signOutUser } =
    useAuth();

  const [threads, setThreads] = useState<ThreadDataset[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>('');
  const [engine, setEngine] = useState<ExtractionEngine>('local');
  const [autoSyncRelate, setAutoSyncRelate] = useState<boolean>(true);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('pipeline');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('ontology');
  const [isHydrated, setIsHydrated] = useState(false);

  const [health, setHealth] = useState<SetupHealthStatus>({
    geminiConfigured: false,
    spritesConfigured: false,
    relateReady: true,
  });

  const [pipelineStatesByThread, setPipelineStatesByThread] = useState<
    Record<string, PipelineState>
  >({});
  const [inspectingStep, setInspectingStep] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [activeClassFilter, setActiveClassFilter] = useState<string | null>(null);

  const [isProcessingStep, setIsProcessingStep] = useState(false);
  const [activeProcessingIndex, setActiveProcessingIndex] = useState<number | null>(null);
  const [isAutoPlaying, setIsAutoPlaying] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importInitialMode, setImportInitialMode] = useState<'csv' | 'transcript'>('csv');
  const [isEmbedOpen, setIsEmbedOpen] = useState(false);
  const [isRelateOpen, setIsRelateOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isSetupGuideOpen, setIsSetupGuideOpen] = useState(false);
  const [syncBadge, setSyncBadge] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const clientIdRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  const revisionsRef = useRef<Record<string, number>>({});
  const isRemoteUpdateRef = useRef<boolean>(false);
  const initialRemoteSyncDoneRef = useRef<boolean>(false);
  const syncedRemoteIdsRef = useRef<Set<string>>(new Set());

  const activeThread = useMemo<ThreadDataset | null>(
    () => threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? null,
    [threads, activeThreadId]
  );

  const pipelineState = useMemo(() => {
    if (!activeThread) return createEmptyPipelineState();
    const saved = pipelineStatesByThread[activeThread.id];
    if (saved) return saved;
    return createEmptyPipelineState();
  }, [pipelineStatesByThread, activeThread]);

  const pipelineStateRef = useRef(pipelineState);
  pipelineStateRef.current = pipelineState;
  const activeThreadRef = useRef(activeThread);
  activeThreadRef.current = activeThread;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const autoSyncRelateRef = useRef(autoSyncRelate);
  autoSyncRelateRef.current = autoSyncRelate;
  const isAutoPlayingRef = useRef(isAutoPlaying);
  isAutoPlayingRef.current = isAutoPlaying;
  const userRef = useRef(user);
  userRef.current = user;
  const geminiReadyRef = useRef(health.geminiConfigured);
  geminiReadyRef.current = health.geminiConfigured;

  const applyServerSnapshot = useCallback((snapshot: WorkspaceApiSnapshot) => {
    const savedThreadsMap = snapshot.threads ?? {};
    const savedList = Object.values(savedThreadsMap);
    if (snapshot.revisions) {
      revisionsRef.current = { ...revisionsRef.current, ...snapshot.revisions };
    }
    if (typeof snapshot.autoSyncRelate === 'boolean') {
      setAutoSyncRelate(snapshot.autoSyncRelate);
    }

    if (savedList.length > 0) {
      setThreads(savedList);
      if (snapshot.pipelineStates) {
        setPipelineStatesByThread(snapshot.pipelineStates);
      }
      if (
        snapshot.activeThreadId &&
        savedList.some((t) => t.id === snapshot.activeThreadId)
      ) {
        setActiveThreadId(snapshot.activeThreadId);
      } else {
        setActiveThreadId((prev) =>
          prev && savedList.some((t) => t.id === prev) ? prev : savedList[0].id
        );
      }
      if (snapshot.engine === 'local' || (snapshot.engine === 'gemini' && geminiReadyRef.current)) {
        setEngine(snapshot.engine);
      }
    } else {
      setThreads([]);
      setPipelineStatesByThread({});
      setActiveThreadId('');
    }
  }, []);

  const persistWorkspace = useCallback(
    async (
      thread: ThreadDataset,
      state: PipelineState,
      prefs?: { activeThreadId?: string; engine?: ExtractionEngine; autoSyncRelate?: boolean }
    ) => {
      if (isRemoteUpdateRef.current) return;
      setSyncBadge('saving');
      try {
        const nextRev = (revisionsRef.current[thread.id] ?? 0) + 1;
        revisionsRef.current[thread.id] = nextRev;
        const nextEngine = prefs?.engine ?? engineRef.current;

        const res = await fetch(`/api/workspaces/${encodeURIComponent(thread.id)}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-client-id': clientIdRef.current,
          },
          body: JSON.stringify({
            thread,
            state,
            activeThreadId: prefs?.activeThreadId ?? thread.id,
            engine: nextEngine,
            autoSyncRelate: prefs?.autoSyncRelate ?? autoSyncRelateRef.current,
            clientId: clientIdRef.current,
          }),
        });
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { revision?: number };
          if (typeof data.revision === 'number') {
            revisionsRef.current[thread.id] = data.revision;
          }
          setSyncBadge('saved');
        }

        if (userRef.current) {
          void saveFirestoreThread(
            userRef.current.uid,
            thread,
            state,
            revisionsRef.current[thread.id] ?? nextRev,
            nextEngine
          ).catch((err) => {
            console.error('Firestore thread sync failed:', err);
          });
        }
      } catch {
        setSyncBadge('idle');
      }
    },
    []
  );

  const persistPreferences = useCallback(
    async (prefs: { activeThreadId?: string | null; engine?: ExtractionEngine; autoSyncRelate?: boolean }) => {
      try {
        await fetch('/api/workspaces/preferences', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'x-client-id': clientIdRef.current,
          },
          body: JSON.stringify({
            ...prefs,
            clientId: clientIdRef.current,
          }),
        });
        if (userRef.current) {
          void saveFirestorePreferences(userRef.current.uid, {
            activeThreadId:
              prefs.activeThreadId !== undefined
                ? prefs.activeThreadId
                : activeThreadRef.current?.id ?? null,
            engine: prefs.engine ?? engineRef.current,
            autoSyncRelate: prefs.autoSyncRelate ?? autoSyncRelateRef.current,
          }).catch((err) => {
            console.error('Firestore prefs sync failed:', err);
          });
        }
      } catch {
        // Non-blocking background sync
      }
    },
    []
  );

  // Hydrate persisted threads, states & server readiness on boot
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [wsRes, healthRes] = await Promise.all([
          fetch('/api/workspaces'),
          fetch('/api/health'),
        ]);
        if (cancelled) return;

        let geminiReady = false;
        if (healthRes.ok) {
          const healthJson = (await healthRes.json()) as HealthApiResponse;
          geminiReady = Boolean(healthJson.geminiConfigured);
          geminiReadyRef.current = geminiReady;
          setHealth({
            geminiConfigured: geminiReady,
            spritesConfigured: Boolean(healthJson.spritesConfigured),
            relateReady: healthJson.relate?.ready !== false,
          });
        }

        if (wsRes.ok) {
          const snapshot = (await wsRes.json()) as WorkspaceApiSnapshot;
          if (cancelled) return;

          const savedList = Object.values(snapshot.threads ?? {});
          if (savedList.length > 0) {
            applyServerSnapshot(snapshot);
            setSyncBadge('saved');
          } else {
            setEngine(geminiReady ? 'gemini' : 'local');
            if (typeof snapshot.autoSyncRelate === 'boolean') {
              setAutoSyncRelate(snapshot.autoSyncRelate);
            }
            const params = new URLSearchParams(window.location.search);
            if (params.get('autostart') === '1') {
              const blank: ThreadDataset = {
                id: `thread-${Date.now()}`,
                title: 'New Message Thread',
                domain: 'General',
                description: 'Blank message workspace.',
                messages: [],
              };
              setThreads([blank]);
              setActiveThreadId(blank.id);
              setPipelineStatesByThread({ [blank.id]: createEmptyPipelineState() });
            }
          }
        }
      } catch {
        // Offline or initial clean state fallback
      } finally {
        if (!cancelled) setIsHydrated(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyServerSnapshot]);

  // Real-time WebSocket synchronization across tabs & backend mutations
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryMs = 800;

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws/sync`;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (closed) return;
        setWsConnected(true);
        retryMs = 800;
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            snapshot?: WorkspaceApiSnapshot;
            threadId?: string;
            thread?: ThreadDataset;
            state?: PipelineState;
            activeThreadId?: string | null;
            engine?: ExtractionEngine;
            autoSyncRelate?: boolean;
            revision?: number;
            originClientId?: string;
          };

          if (msg.originClientId && msg.originClientId === clientIdRef.current) {
            return;
          }

          if (msg.type === 'workspace:init' && msg.snapshot) {
            if (Object.keys(msg.snapshot.threads ?? {}).length > 0) {
              isRemoteUpdateRef.current = true;
              applyServerSnapshot(msg.snapshot);
              setSyncBadge('saved');
              queueMicrotask(() => {
                isRemoteUpdateRef.current = false;
              });
            }
          } else if (msg.type === 'workspace:updated' && msg.threadId && msg.state) {
            const incomingRev = msg.revision ?? 0;
            const localRev = revisionsRef.current[msg.threadId] ?? 0;
            if (incomingRev < localRev) return;

            revisionsRef.current[msg.threadId] = incomingRev;
            isRemoteUpdateRef.current = true;

            if (msg.thread) {
              setThreads((prev) => {
                const exists = prev.some((t) => t.id === msg.threadId);
                return exists
                  ? prev.map((t) => (t.id === msg.threadId ? msg.thread! : t))
                  : [msg.thread!, ...prev];
              });
            }
            setPipelineStatesByThread((prev) => ({
              ...prev,
              [msg.threadId!]: msg.state!,
            }));
            if (typeof msg.autoSyncRelate === 'boolean') {
              setAutoSyncRelate(msg.autoSyncRelate);
            }
            if (msg.engine) {
              setEngine(msg.engine);
            }
            setSyncBadge('saved');
            queueMicrotask(() => {
              isRemoteUpdateRef.current = false;
            });
          } else if (msg.type === 'workspace:deleted' && msg.threadId) {
            isRemoteUpdateRef.current = true;
            setThreads((prev) => prev.filter((t) => t.id !== msg.threadId));
            setPipelineStatesByThread((prev) => {
              const next = { ...prev };
              delete next[msg.threadId!];
              return next;
            });
            delete revisionsRef.current[msg.threadId];
            setActiveThreadId((prev) =>
              prev === msg.threadId ? msg.activeThreadId ?? '' : prev
            );
            queueMicrotask(() => {
              isRemoteUpdateRef.current = false;
            });
          } else if (msg.type === 'workspace:prefs') {
            if (typeof msg.autoSyncRelate === 'boolean') {
              setAutoSyncRelate(msg.autoSyncRelate);
            }
            if (msg.engine) {
              setEngine(msg.engine);
            }
          }
        } catch {
          // Ignore invalid WS frames
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setWsConnected(false);
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (closed) return;
      reconnectTimer = window.setTimeout(() => {
        retryMs = Math.min(10000, Math.round(retryMs * 1.6));
        connect();
      }, retryMs);
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [applyServerSnapshot]);

  const activeUserId = user?.uid ?? null;

  // Authenticated Firestore Real-Time Synchronization (only runs when authReady && activeUserId)
  useEffect(() => {
    initialRemoteSyncDoneRef.current = false;
    syncedRemoteIdsRef.current = new Set();
    if (!authReady || !activeUserId) return;

    const unsubscribe = subscribeUserWorkspaces(activeUserId, {
      onThreadsSnapshot: (records) => {
        const isFirstSnapshot = !initialRemoteSyncDoneRef.current;
        initialRemoteSyncDoneRef.current = true;

        const remoteIds = new Set(records.map((r) => r.thread.id));
        const deletedRemoteIds: string[] = [];
        for (const prevId of syncedRemoteIdsRef.current) {
          if (!remoteIds.has(prevId)) {
            deletedRemoteIds.push(prevId);
          }
        }
        syncedRemoteIdsRef.current = remoteIds;

        // If user created local threads before signing in, push unsynced ones once to Firestore
        if (isFirstSnapshot) {
          setThreads((currentThreads) => {
            setPipelineStatesByThread((currentStates) => {
              for (const localThread of currentThreads) {
                if (!remoteIds.has(localThread.id)) {
                  const localState = currentStates[localThread.id] ?? createEmptyPipelineState();
                  const localRev = revisionsRef.current[localThread.id] ?? 1;
                  void saveFirestoreThread(
                    activeUserId,
                    localThread,
                    localState,
                    localRev,
                    engineRef.current
                  ).catch((err) => {
                    console.error('Initial cloud push failed:', err);
                  });
                }
              }
              return currentStates;
            });
            return currentThreads;
          });
        }

        if (records.length === 0 && deletedRemoteIds.length === 0) return;

        isRemoteUpdateRef.current = true;
        setThreads((prev) => {
          const mergedMap = new Map<string, ThreadDataset>();
          for (const t of prev) {
            if (!deletedRemoteIds.includes(t.id)) {
              mergedMap.set(t.id, t);
            }
          }
          for (const rec of records) {
            const existingLocal = mergedMap.get(rec.thread.id);
            const localRev = revisionsRef.current[rec.thread.id] ?? -1;
            const shouldAdopt =
              rec.revision > localRev || (!existingLocal && rec.revision >= 0);

            if (shouldAdopt) {
              // Preserve fuller local messages if cloud record was size-compacted
              const preservedMessages =
                existingLocal && existingLocal.messages.length > rec.thread.messages.length
                  ? existingLocal.messages
                  : rec.thread.messages;
              mergedMap.set(rec.thread.id, {
                ...rec.thread,
                messages: preservedMessages,
              });
            }
          }
          return Array.from(mergedMap.values());
        });

        setPipelineStatesByThread((prev) => {
          const next = { ...prev };
          for (const delId of deletedRemoteIds) {
            delete next[delId];
            delete revisionsRef.current[delId];
          }
          for (const rec of records) {
            const existingState = next[rec.thread.id];
            const localRev = revisionsRef.current[rec.thread.id] ?? -1;
            const shouldAdopt =
              rec.revision > localRev || (!existingState && rec.revision >= 0);
            if (shouldAdopt) {
              revisionsRef.current[rec.thread.id] = rec.revision;
              next[rec.thread.id] = rec.state;
            }
          }
          return next;
        });

        if (records.length > 0) {
          setActiveThreadId((prev) => {
            if (prev && !deletedRemoteIds.includes(prev)) return prev;
            return records[0].thread.id;
          });
        }
        setSyncBadge('saved');
        queueMicrotask(() => {
          isRemoteUpdateRef.current = false;
        });
      },
      onPreferencesSnapshot: (prefs) => {
        if (!prefs) {
          void saveFirestorePreferences(activeUserId, {
            activeThreadId: activeThreadRef.current?.id ?? null,
            engine: engineRef.current,
            autoSyncRelate: autoSyncRelateRef.current,
          }).catch(() => undefined);
          return;
        }
        setAutoSyncRelate(prefs.autoSyncRelate);
        if (prefs.engine === 'local' || (prefs.engine === 'gemini' && geminiReadyRef.current)) {
          setEngine(prefs.engine);
        }
      },
      onError: (err) => {
        console.error('Firestore subscription error:', err.message);
      },
    });

    return () => unsubscribe();
  }, [authReady, activeUserId]);

  const canInspectSteps = useMemo(() => {
    if (pipelineState.processedCount === 0) return true;
    return (
      pipelineState.deltas.length >= pipelineState.processedCount &&
      pipelineState.deltas[0]?.stepIndex === 0
    );
  }, [pipelineState.deltas, pipelineState.processedCount]);

  const displayedState = useMemo(() => {
    if (!activeThread) return createEmptyPipelineState();
    if (
      canInspectSteps &&
      inspectingStep !== null &&
      inspectingStep >= 0 &&
      inspectingStep < pipelineState.processedCount
    ) {
      return replayPipelineUpTo(activeThread.messages, pipelineState.deltas, inspectingStep);
    }
    return pipelineState;
  }, [canInspectSteps, inspectingStep, pipelineState, activeThread]);

  // Keep inspector selections synchronized if nodes/edges are merged, rewound, or deleted
  useEffect(() => {
    if (selectedNodeId && !displayedState.nodes[selectedNodeId]) {
      setSelectedNodeId(null);
    }
    if (selectedEdgeId && !displayedState.edges[selectedEdgeId]) {
      setSelectedEdgeId(null);
    }
  }, [displayedState, selectedNodeId, selectedEdgeId]);

  const selectThread = useCallback(
    (threadId: string) => {
      const target = threads.find((t) => t.id === threadId);
      if (!target) return;
      setIsAutoPlaying(false);
      setActiveThreadId(threadId);
      setInspectingStep(null);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setActiveClassFilter(null);
      setErrorBanner(null);
      setStatusMessage(null);
      setPipelineStatesByThread((prev) => {
        if (prev[threadId]) return prev;
        return {
          ...prev,
          [threadId]: createEmptyPipelineState(),
        };
      });
      void persistPreferences({ activeThreadId: threadId });
    },
    [threads, persistPreferences]
  );

  const handleCreateBlankThread = useCallback(
    (rawTitle?: string) => {
      const title = rawTitle?.trim() || `Message Thread ${threads.length + 1}`;
      const newThread: ThreadDataset = {
        id: `thread-${Date.now()}`,
        title,
        domain: 'General',
        description: 'Live message thread.',
        messages: [],
      };
      const emptyState = createEmptyPipelineState();
      setIsAutoPlaying(false);
      setThreads((prev) => [newThread, ...prev]);
      setActiveThreadId(newThread.id);
      setPipelineStatesByThread((prev) => ({
        ...prev,
        [newThread.id]: emptyState,
      }));
      setInspectingStep(null);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setActiveClassFilter(null);
      setErrorBanner(null);
      setStatusMessage(null);
      setActiveTab('pipeline');
      void persistWorkspace(newThread, emptyState, { activeThreadId: newThread.id });
    },
    [threads.length, persistWorkspace]
  );

  const ingestSingleMessage = useCallback(
    async (targetMessage?: ThreadMessage): Promise<boolean> => {
      const currentState = pipelineStateRef.current;
      const thread = activeThreadRef.current;
      if (!thread) return false;

      const nextIndex = targetMessage ? targetMessage.index : currentState.processedCount;
      const message = targetMessage ?? thread.messages[nextIndex];

      if (!message) {
        setIsAutoPlaying(false);
        return false;
      }

      setIsProcessingStep(true);
      setActiveProcessingIndex(message.index);
      setErrorBanner(null);
      setInspectingStep(null);

      try {
        let delta: ExtractionDelta;
        const selectedEngine = engineRef.current;

        if (selectedEngine === 'local') {
          delta = runLocalExtraction(message, currentState);
        } else {
          const recentMessages = thread.messages.slice(Math.max(0, message.index - 4), message.index);
          const response = await fetch('/api/ingest/step', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message,
              recentMessages,
              existingNodes: Object.values(currentState.nodes).map((n) => ({
                label: n.label,
                className: n.className,
                aliases: n.aliases,
              })),
              existingClasses: Object.values(currentState.classes).map((c) => ({
                name: c.name,
                parentClass: c.parentClass,
                attributes: c.attributes,
              })),
              existingPredicates: Object.values(currentState.predicates).map((p) => ({
                name: p.name,
                domainClasses: p.domainClasses,
                rangeClasses: p.rangeClasses,
              })),
              engine: selectedEngine,
            }),
          });

          const payload = (await response.json().catch(() => ({}))) as {
            delta?: ExtractionDelta;
            notice?: string;
            error?: string;
          };

          if (!response.ok || !payload.delta) {
            throw new Error(payload.error || 'Failed to analyze message step.');
          }
          if (payload.notice) {
            setStatusMessage(payload.notice);
          }
          delta = payload.delta;
        }

        const nextState = applyExtractionDelta(currentState, delta, message);
        setPipelineStatesByThread((prev) => ({
          ...prev,
          [thread.id]: nextState,
        }));
        void persistWorkspace(thread, nextState);
        return true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Message analysis failed.';
        setErrorBanner(msg);
        setIsAutoPlaying(false);
        return false;
      } finally {
        setIsProcessingStep(false);
        setActiveProcessingIndex(null);
      }
    },
    [persistWorkspace]
  );

  useEffect(() => {
    if (!isAutoPlaying || isProcessingStep || !activeThread) return;

    const remaining = activeThread.messages.length - pipelineState.processedCount;
    if (remaining <= 0) {
      setIsAutoPlaying(false);
      return;
    }

    const timer = window.setTimeout(() => {
      if (isAutoPlayingRef.current) {
        void ingestSingleMessage();
      }
    }, 550);

    return () => window.clearTimeout(timer);
  }, [
    isAutoPlaying,
    isProcessingStep,
    activeThread,
    pipelineState.processedCount,
    ingestSingleMessage,
  ]);

  const handleReset = () => {
    if (!activeThread) return;
    setIsAutoPlaying(false);
    setInspectingStep(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setActiveClassFilter(null);
    setErrorBanner(null);
    setStatusMessage(null);
    const emptyState = createEmptyPipelineState();
    setPipelineStatesByThread((prev) => ({
      ...prev,
      [activeThread.id]: emptyState,
    }));
    void persistWorkspace(activeThread, emptyState);
  };

  const handleAppendMessage = async (sender: string, text: string) => {
    if (!activeThread) return;
    const currentThread = activeThread;
    const newMsg: ThreadMessage = {
      id: `${currentThread.id}-msg-${Date.now()}`,
      index: currentThread.messages.length,
      sender,
      timestamp: new Date().toTimeString().slice(0, 5),
      text,
    };

    const updatedThread: ThreadDataset = {
      ...currentThread,
      messages: [...currentThread.messages, newMsg],
    };

    setThreads((prev) => prev.map((t) => (t.id === updatedThread.id ? updatedThread : t)));
    activeThreadRef.current = updatedThread;

    if (pipelineState.processedCount === currentThread.messages.length) {
      await ingestSingleMessage(newMsg);
    } else {
      void persistWorkspace(updatedThread, pipelineState);
    }
  };

  const handleImportDatasets = (datasets: ThreadDataset[], autoIngestFirst = true) => {
    if (datasets.length === 0) return;
    setIsAutoPlaying(false);
    setThreads((prev) => [...datasets, ...prev]);
    const primary = datasets[0];
    setActiveThreadId(primary.id);
    setInspectingStep(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setActiveClassFilter(null);
    setErrorBanner(null);

    const totalMsgs = datasets.reduce((sum, d) => sum + d.messages.length, 0);
    setStatusMessage(
      datasets.length > 1
        ? `Loaded ${datasets.length} conversations (${totalMsgs} total messages). Showing "${primary.title}".`
        : `Loaded "${primary.title}" (${primary.messages.length} messages).`
    );

    const newStates: Record<string, PipelineState> = {};
    for (const ds of datasets) {
      newStates[ds.id] = autoIngestFirst
        ? createInitialPipelineState(ds, Math.min(2, ds.messages.length))
        : createEmptyPipelineState();
    }

    setPipelineStatesByThread((prev) => ({ ...prev, ...newStates }));
    setActiveTab('pipeline');

    void (async () => {
      await persistWorkspace(primary, newStates[primary.id], { activeThreadId: primary.id });
      for (const ds of datasets.slice(1)) {
        await persistWorkspace(ds, newStates[ds.id], { activeThreadId: primary.id });
      }
    })();
  };

  const handleDeleteThread = async () => {
    if (!activeThread) return;
    const targetId = activeThread.id;
    const targetTitle = activeThread.title;

    const remaining = threads.filter((t) => t.id !== targetId);
    const fallback = remaining[0] ?? null;
    setThreads(remaining);
    setActiveThreadId(fallback?.id ?? '');
    setInspectingStep(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setActiveClassFilter(null);
    setStatusMessage(remaining.length > 0 ? `Removed thread "${targetTitle}".` : null);

    setPipelineStatesByThread((prev) => {
      const next = { ...prev };
      delete next[targetId];
      return next;
    });

    try {
      await fetch(`/api/workspaces/${encodeURIComponent(targetId)}`, {
        method: 'DELETE',
        headers: { 'x-client-id': clientIdRef.current },
      });
      if (userRef.current) {
        void deleteFirestoreThread(userRef.current.uid, targetId).catch((err) => {
          console.error('Firestore delete sync failed:', err);
        });
      }
      if (fallback) {
        await persistPreferences({ activeThreadId: fallback.id });
      }
    } catch {
      // Ignore network errors on cleanup
    }
  };

  const openImportModal = (mode: 'csv' | 'transcript' = 'csv') => {
    setImportInitialMode(mode);
    setIsImportOpen(true);
  };

  const nodeCount = Object.keys(displayedState.nodes).length;
  const edgeCount = Object.keys(displayedState.edges).length;
  const classCount = Object.keys(displayedState.classes).length;
  const totalMessages = activeThread?.messages.length ?? 0;
  const hasRemainingMessages = Boolean(activeThread && pipelineState.processedCount < totalMessages);
  const nextMessageNum = pipelineState.processedCount + 1;

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenImport={() => openImportModal('csv')}
      />

      {/* Mobile Navigation Fallback */}
      <nav
        aria-label="Mobile sections"
        className="md:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center justify-between gap-1"
      >
        {(
          [
            { id: 'pipeline', label: 'Pipeline' },
            { id: 'atlas', label: 'ATLAS' },
            { id: 'ontology', label: 'Ontology' },
            { id: 'explorer', label: 'Explorer' },
            { id: 'export', label: 'Export' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeTab === item.id
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* Workspace Pipeline Control Bar (shown whenever user has at least 1 thread on pipeline/ontology/explorer/export views) */}
      {activeThread && activeTab !== 'atlas' && (
        <div className="bg-white border-b border-slate-200 px-4 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <div className="flex items-center gap-1.5">
              <label htmlFor="thread-select" className="text-xs font-medium text-slate-500 whitespace-nowrap">
                Thread
              </label>
              <select
                id="thread-select"
                value={activeThread.id}
                onChange={(e) => selectThread(e.target.value)}
                className="px-2 py-1.5 text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 max-w-[168px]"
              >
                {threads.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} ({t.messages.length})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => handleCreateBlankThread()}
                aria-label="New blank thread"
                title="Create a new blank thread"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteThread()}
                aria-label={`Delete thread ${activeThread.title}`}
                title="Delete current thread"
                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => openImportModal('csv')}
              className="px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Upload CSV</span>
            </button>

            <button
              type="button"
              onClick={() => setIsEmbedOpen(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Cpu className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
              <span>AI Search</span>
            </button>

            <button
              type="button"
              onClick={() => setIsChatOpen(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
              <span>AI Assistant</span>
            </button>

            <button
              type="button"
              onClick={() => setIsRelateOpen(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              <span>Database</span>
            </button>

            <div className="flex items-center gap-1.5">
              <label htmlFor="engine-select" className="text-xs font-medium text-slate-500 whitespace-nowrap">
                Mode
              </label>
              <select
                id="engine-select"
                value={engine}
                onChange={(e) => {
                  const nextEngine = e.target.value as ExtractionEngine;
                  setEngine(nextEngine);
                  void persistPreferences({ engine: nextEngine });
                }}
                className="px-2 py-1.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              >
                <option value="local">Built-in (No Key)</option>
                <option value="gemini">
                  Gemini AI{health.geminiConfigured ? '' : ' (Key Needed)'}
                </option>
              </select>
            </div>

            <div className="h-4 w-px bg-slate-200 hidden sm:block" aria-hidden="true" />

            {/* Sequential Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!hasRemainingMessages || isProcessingStep || isAutoPlaying}
                onClick={() => void ingestSingleMessage()}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <StepForward className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {isProcessingStep
                    ? 'Analyzing...'
                    : hasRemainingMessages
                      ? `Next (#${nextMessageNum})`
                      : 'All Analyzed'}
                </span>
              </button>

              <button
                type="button"
                disabled={!hasRemainingMessages && !isAutoPlaying}
                onClick={() => setIsAutoPlaying((prev) => !prev)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                  isAutoPlaying
                    ? 'bg-blue-50 text-blue-700 border-blue-300 hover:bg-blue-100'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50 disabled:opacity-40'
                }`}
              >
                {isAutoPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Auto-Play</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={!hasRemainingMessages || isProcessingStep}
                onClick={() => {
                  const remaining = activeThread.messages.slice(pipelineState.processedCount);
                  if (remaining.length === 0) return;

                  if (engine === 'gemini') {
                    if (!health.geminiConfigured) {
                      setErrorBanner(
                        'GEMINI_API_KEY is not configured in Settings > Secrets. Add your key or switch Mode to Built-in (No Key).'
                      );
                      return;
                    }
                    if (remaining.length <= 15) {
                      setErrorBanner(null);
                      setStatusMessage(
                        `Processing ${remaining.length} remaining messages with Gemini AI — click Pause anytime to stop.`
                      );
                      setIsAutoPlaying(true);
                      return;
                    }
                    setStatusMessage(
                      `Processed ${remaining.length} messages using Built-in Mode to stay within free-tier rate limits.`
                    );
                  }

                  setErrorBanner(null);
                  setIsAutoPlaying(false);
                  const next = applyExtractionBatch(pipelineState, remaining, runLocalExtraction);
                  setPipelineStatesByThread((prev) => ({
                    ...prev,
                    [activeThread.id]: next,
                  }));
                  setInspectingStep(null);
                  void persistWorkspace(activeThread, next);
                }}
                aria-label="Process all remaining messages"
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
                title="Process all remaining messages at once"
              >
                <FastForward className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="xl:hidden">All</span>
                <span className="hidden xl:inline">Process All</span>
              </button>

              <button
                type="button"
                onClick={handleReset}
                aria-label="Reset thread analysis"
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                onClick={() => setIsSetupGuideOpen(true)}
                aria-label="Open quick setup guide"
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
              >
                <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Guide</span>
              </button>
            </div>
          </div>

          {/* Clean Unboxed Tabular Metrics */}
          <div
            data-testid="pipeline-counters"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 font-mono tabular-nums"
          >
            <span>
              Messages <strong className="text-slate-900">{displayedState.processedCount}/{totalMessages}</strong>
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span>
              Items <strong className="text-slate-900">{nodeCount}</strong>
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span>
              Links <strong className="text-slate-900">{edgeCount}</strong>
            </span>
            <span className="text-slate-300 hidden sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">
              Types <strong className="text-slate-900">{classCount}</strong>
            </span>
            <span className="text-slate-300 hidden md:inline" aria-hidden="true">·</span>
            <span
              data-testid="live-sync-status"
              className={`hidden md:inline font-sans font-medium ${
                syncBadge === 'saving'
                  ? 'text-blue-700'
                  : wsConnected || syncBadge === 'saved'
                    ? 'text-emerald-700'
                    : 'text-slate-500'
              }`}
            >
              {syncBadge === 'saving'
                ? 'Syncing...'
                : user
                  ? 'Cloud Synced'
                  : wsConnected
                    ? 'In Sync'
                    : 'Saved'}
            </span>
            {!user ? (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="ml-1 px-2 py-1 text-[11px] font-sans font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded inline-flex items-center gap-1 transition-colors disabled:opacity-50"
              >
                <Cloud className="w-3 h-3" aria-hidden="true" />
                <span>{isSigningIn ? 'Signing in...' : 'Sign in'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void signOutUser()}
                title={`Signed in as ${user.email ?? 'Google User'} — Click to sign out`}
                className="ml-1 px-2 py-1 text-[11px] font-sans font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded inline-flex items-center gap-1 transition-colors max-w-[160px]"
              >
                <Cloud className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{user.email ?? 'Signed in'}</span>
                <LogOut className="w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {authError && (
        <div
          role="alert"
          className="bg-amber-50 border-b border-amber-200 px-6 py-1.5 text-xs text-amber-900 flex items-center justify-between gap-4"
        >
          <span>Google Sign-In note: {authError}</span>
          <button
            type="button"
            onClick={clearAuthError}
            className="text-amber-700 hover:text-amber-950 shrink-0 font-medium"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Contextual Error / Notice Banner */}
      {errorBanner && (
        <div
          role="alert"
          className="bg-red-50 border-b border-red-200 px-6 py-2 text-xs text-red-800 flex items-center justify-between gap-4"
        >
          <span>{errorBanner}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setEngine('local');
                void persistPreferences({ engine: 'local' });
                setErrorBanner(null);
              }}
              className="font-semibold underline hover:text-red-950"
            >
              Use Built-in Mode (No Key)
            </button>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-red-600 hover:text-red-900"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {statusMessage && !errorBanner && (
        <div className="bg-blue-50 border-b border-blue-200 px-6 py-1.5 text-xs text-blue-800 flex items-center justify-between gap-4">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-blue-600 hover:text-blue-900 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Viewport */}
      <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {activeTab === 'pipeline' && !activeThread && isHydrated && (
          <WelcomeSetupView
            health={health}
            userEmail={user?.email ?? null}
            isSigningIn={isSigningIn}
            onSignInGoogle={() => void signInWithGoogle()}
            onSignOut={() => void signOutUser()}
            onOpenCsvImport={() => openImportModal('csv')}
            onOpenTextImport={() => openImportModal('transcript')}
            onCreateBlankThread={handleCreateBlankThread}
          />
        )}

        {activeTab === 'pipeline' && !activeThread && !isHydrated && <ViewFallback />}

        {activeTab === 'pipeline' && activeThread && (
          <>
            <ThreadStreamPane
              threadId={activeThread.id}
              messages={activeThread.messages}
              processedCount={pipelineState.processedCount}
              inspectingStep={inspectingStep}
              canInspectSteps={canInspectSteps}
              isProcessingStep={isProcessingStep}
              activeProcessingIndex={activeProcessingIndex}
              nodes={displayedState.nodes}
              onSelectStep={(step) => setInspectingStep(step)}
              onSelectNode={(nodeId) => {
                setSelectedNodeId(nodeId);
                setSelectedEdgeId(null);
                setInspectorTab('inspector');
              }}
              onStepNext={() => void ingestSingleMessage()}
              onAppendMessage={(sender, text) => void handleAppendMessage(sender, text)}
            />

            <KnowledgeGraphCanvas
              threadId={activeThread.id}
              nodes={displayedState.nodes}
              edges={displayedState.edges}
              classes={displayedState.classes}
              highlights={displayedState.highlights}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              activeClassFilter={activeClassFilter}
              onClassFilterChange={setActiveClassFilter}
              onSelectNode={(nodeId) => {
                setSelectedNodeId(nodeId);
                setSelectedEdgeId(null);
                if (nodeId) setInspectorTab('inspector');
              }}
              onSelectEdge={(edgeId) => {
                setSelectedEdgeId(edgeId);
                setSelectedNodeId(null);
                if (edgeId) setInspectorTab('inspector');
              }}
              onIngestFirstMessage={() => void ingestSingleMessage()}
              hasMessages={activeThread.messages.length > 0}
            />

            <RightInspectorPane
              state={displayedState}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              activeClassFilter={activeClassFilter}
              onToggleClassFilter={(clsName) =>
                setActiveClassFilter((prev) => (prev === clsName ? null : clsName))
              }
              onSelectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedEdgeId(null);
              }}
              onMergeNodes={(srcId, tgtId) => {
                setInspectingStep(null);
                const merged = mergeNodesInState(pipelineState, srcId, tgtId);
                setPipelineStatesByThread((prev) => ({
                  ...prev,
                  [activeThread.id]: merged,
                }));
                void persistWorkspace(activeThread, merged);
              }}
              onReclassifyNode={(nodeId, newClass) => {
                setInspectingStep(null);
                const updated = reclassifyNodeInState(pipelineState, nodeId, newClass);
                setPipelineStatesByThread((prev) => ({
                  ...prev,
                  [activeThread.id]: updated,
                }));
                void persistWorkspace(activeThread, updated);
              }}
            />
          </>
        )}

        {activeTab === 'atlas' && (
          <Suspense fallback={<ViewFallback />}>
            <AtlasView activeThread={activeThread} />
          </Suspense>
        )}

        {activeTab === 'ontology' && (
          <Suspense fallback={<ViewFallback />}>
            <OntologySchemaView
              state={displayedState}
              onGoToPipeline={() => setActiveTab('pipeline')}
            />
          </Suspense>
        )}

        {activeTab === 'explorer' && (
          <Suspense fallback={<ViewFallback />}>
            <GraphExplorerView
              state={displayedState}
              onInspectNodeInPipeline={(nodeId) => {
                setSelectedNodeId(nodeId);
                setSelectedEdgeId(null);
                setInspectorTab('inspector');
                setActiveTab('pipeline');
              }}
              onInspectEdgeInPipeline={(edgeId) => {
                setSelectedEdgeId(edgeId);
                setSelectedNodeId(null);
                setInspectorTab('inspector');
                setActiveTab('pipeline');
              }}
            />
          </Suspense>
        )}

        {activeTab === 'export' && (
          <Suspense fallback={<ViewFallback />}>
            <ExportView
              state={displayedState}
              threadTitle={activeThread?.title ?? 'Empty Workspace'}
            />
          </Suspense>
        )}
      </main>

      <Suspense fallback={null}>
        {isImportOpen && (
          <ImportThreadModal
            isOpen={isImportOpen}
            initialMode={importInitialMode}
            onClose={() => setIsImportOpen(false)}
            onImportDatasets={handleImportDatasets}
          />
        )}
        {isEmbedOpen && activeThread && (
          <EmbeddingModal
            isOpen={isEmbedOpen}
            onClose={() => setIsEmbedOpen(false)}
            state={displayedState}
            messages={activeThread.messages}
            threadTitle={activeThread.title}
            onFocusNode={(nodeId) => {
              setSelectedNodeId(nodeId);
              setSelectedEdgeId(null);
              setInspectorTab('inspector');
              setActiveTab('pipeline');
            }}
          />
        )}
        {isRelateOpen && activeThread && (
          <RelateDbModal
            isOpen={isRelateOpen}
            onClose={() => setIsRelateOpen(false)}
            state={displayedState}
            threadTitle={activeThread.title}
            autoSyncRelate={autoSyncRelate}
            onToggleAutoSync={(enabled) => {
              setAutoSyncRelate(enabled);
              void persistPreferences({ autoSyncRelate: enabled });
            }}
          />
        )}
        {isChatOpen && activeThread && (
          <GeminiChatDrawer
            key={activeThread.id}
            isOpen={isChatOpen}
            onClose={() => setIsChatOpen(false)}
            state={displayedState}
            threadTitle={activeThread.title}
            totalMessages={activeThread.messages.length}
          />
        )}
      </Suspense>

      <SetupGuideModal
        isOpen={isSetupGuideOpen}
        onClose={() => setIsSetupGuideOpen(false)}
        health={health}
      />
    </div>
  );
}
