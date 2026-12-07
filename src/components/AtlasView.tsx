import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Clock,
  GitBranch,
  History,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type {
  AtlasSnapshot,
  ConflictCase,
  OntologyVersionSpec,
  SemanticAnnotation,
  SemanticEntity,
  TypedRelationEdge,
} from '../atlas/types';
import type { ThreadDataset } from '../pipeline/types';

interface AtlasViewProps {
  activeThread: ThreadDataset | null;
}

interface WorkspaceSummary {
  workspaceId: string;
  virtualClockSeq: number;
  ontologyVersion: string;
  schemaVersion: number;
  updatedAt: string;
}

interface AgentQueryResponse {
  mode: string;
  answer: string;
  compiled: {
    asOfSeq: number;
    virtualClockSeq: number;
    perspectiveId: string;
    contextBriefMarkdown: string;
    matchedEntities: SemanticEntity[];
    activePropositions: AtlasSnapshot['propositions'];
    openConflicts: ConflictCase[];
  };
}

interface TraversalResponse {
  entity: SemanticEntity | null;
  outgoing: Array<{ edge: TypedRelationEdge; target: SemanticEntity }>;
  incoming: Array<{ edge: TypedRelationEdge; source: SemanticEntity }>;
}

type CenterMode = 'graph' | 'wiki';
type RightMode = 'claims' | 'validators' | 'ontology';

function renderHighlightedSegments(
  rawText: string,
  annotations: SemanticAnnotation[],
  selectedAnnId: string | null,
  onSelectAnn: (id: string) => void
) {
  if (annotations.length === 0) {
    return <span>{rawText}</span>;
  }

  // Build non-overlapping atomic character boundaries so overlapping spans layer cleanly!
  const boundarySet = new Set<number>([0, rawText.length]);
  for (const ann of annotations) {
    if (ann.startOffset >= 0 && ann.endOffset <= rawText.length && ann.startOffset < ann.endOffset) {
      boundarySet.add(ann.startOffset);
      boundarySet.add(ann.endOffset);
    }
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  return boundaries.slice(0, -1).map((start, idx) => {
    const end = boundaries[idx + 1];
    const slice = rawText.slice(start, end);
    const covering = annotations.filter((a) => a.startOffset <= start && a.endOffset >= end);
    if (covering.length === 0) {
      return <span key={`${start}-${end}`}>{slice}</span>;
    }

    const top = covering[covering.length - 1];
    const primary = covering[0];
    const isSelected = covering.some((c) => c.annotationId === selectedAnnId);
    const hasOverlap = covering.length > 1;

    return (
      <button
        key={`${start}-${end}`}
        type="button"
        onClick={() => onSelectAnn(top.annotationId)}
        title={covering.map((c) => `${c.entityType}: "${c.exactSpan}" [${c.startOffset}..${c.endOffset}]`).join(' | ')}
        className={`inline text-left rounded-sm px-0.5 transition-colors cursor-pointer ${
          isSelected ? 'ring-1 ring-slate-900 bg-slate-200/70' : 'hover:bg-slate-100'
        }`}
        style={{
          borderBottom: `2px solid ${primary.colorHex}`,
          borderTop: hasOverlap ? `2px dashed ${top.colorHex}` : undefined,
        }}
      >
        {slice}
      </button>
    );
  });
}

export const AtlasView: React.FC<AtlasViewProps> = ({ activeThread }) => {
  const defaultWsId = useMemo(
    () => (activeThread?.id ? `atlas-${activeThread.id.slice(0, 40)}` : 'atlas-operations'),
    [activeThread?.id]
  );

  const [workspaceId, setWorkspaceId] = useState<string>(defaultWsId);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [perspectiveId, setPerspectiveId] = useState<string>('global');
  const [asOfSeq, setAsOfSeq] = useState<number | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<AtlasSnapshot | null>(null);
  const [ontology, setOntology] = useState<OntologyVersionSpec | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Single-message virtual clock ingestion inputs
  const [senderInput, setSenderInput] = useState<string>('Alex Kim');
  const [textInput, setTextInput] = useState<string>('');
  const [newPerspectiveInput, setNewPerspectiveInput] = useState<string>('');

  // Inspector selections
  const [centerMode, setCenterMode] = useState<CenterMode>('graph');
  const [rightMode, setRightMode] = useState<RightMode>('claims');
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [traversal, setTraversal] = useState<TraversalResponse | null>(null);

  // Grounded agent query state
  const [agentQuery, setAgentQuery] = useState<string>('');
  const [agentResult, setAgentResult] = useState<AgentQueryResponse | null>(null);
  const [diagnosticsNote, setDiagnosticsNote] = useState<string | null>(null);

  useEffect(() => {
    setWorkspaceId(defaultWsId);
    setAsOfSeq(undefined);
    setSelectedEntityId(null);
    setTraversal(null);
    setAgentResult(null);
  }, [defaultWsId]);

  const loadAtlasState = useCallback(
    async (targetWs = workspaceId, targetSeq = asOfSeq, targetPersp = perspectiveId) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams();
        if (targetSeq !== undefined) params.set('asOfSeq', String(targetSeq));
        params.set('perspectiveId', targetPersp);

        const [stateRes, listRes] = await Promise.all([
          fetch(`/api/atlas/${encodeURIComponent(targetWs)}/state?${params.toString()}`),
          fetch('/api/atlas/workspaces'),
        ]);
        const stateJson = (await stateRes.json()) as {
          snapshot?: AtlasSnapshot;
          ontology?: OntologyVersionSpec;
          error?: string;
        };
        if (!stateRes.ok || !stateJson.snapshot) {
          throw new Error(stateJson.error || 'Failed to load ATLAS SurrealDB state.');
        }
        setSnapshot(stateJson.snapshot);
        if (stateJson.ontology) setOntology(stateJson.ontology);

        if (listRes.ok) {
          const listJson = (await listRes.json()) as { workspaces?: WorkspaceSummary[] };
          if (listJson.workspaces) setWorkspaces(listJson.workspaces);
        }
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach ATLAS backend.');
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, asOfSeq, perspectiveId]
  );

  useEffect(() => {
    void loadAtlasState(workspaceId, asOfSeq, perspectiveId);
  }, [workspaceId, asOfSeq, perspectiveId, loadAtlasState]);

  // Traverse neighbors strictly at asOfSeq when an entity is selected
  useEffect(() => {
    if (!selectedEntityId || perspectiveId === '__all__') {
      setTraversal(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const params = new URLSearchParams();
        if (asOfSeq !== undefined) params.set('asOfSeq', String(asOfSeq));
        params.set('perspectiveId', perspectiveId);
        const res = await fetch(
          `/api/atlas/${encodeURIComponent(workspaceId)}/traverse/${encodeURIComponent(selectedEntityId)}?${params.toString()}`
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as TraversalResponse;
        if (!cancelled) setTraversal(json);
      } catch {
        // Ignore transient traversal failures
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, selectedEntityId, asOfSeq, perspectiveId]);

  const entityColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const et of ontology?.entityTypes ?? []) {
      map[et.name] = et.colorHex;
    }
    return map;
  }, [ontology]);

  const entityById = useMemo(() => {
    const map: Record<string, SemanticEntity> = {};
    for (const e of snapshot?.entities ?? []) {
      map[e.entityId] = e;
    }
    return map;
  }, [snapshot?.entities]);

  const handleIngestSingle = async (
    sender: string,
    rawText: string,
    messageId?: string,
    timestampLabel?: string
  ) => {
    setBusyAction('ingest');
    setErrorMsg(null);
    setNotice(null);
    try {
      const targetPersp = perspectiveId === '__all__' ? 'global' : perspectiveId;
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messageId,
          sender,
          timestampLabel,
          rawText,
          perspectiveId: targetPersp,
          threadId: activeThread?.id ?? workspaceId,
        }),
      });
      const json = (await res.json()) as {
        accepted?: boolean;
        seq?: number;
        conflictsCreated?: ConflictCase[];
        supersededProps?: unknown[];
        decision?: { decisionReason?: string };
        error?: string;
      };
      if (!res.ok && res.status !== 422) {
        throw new Error(json.error || 'Ingestion request failed.');
      }
      if (!json.accepted) {
        setErrorMsg(json.decision?.decisionReason || 'Validators rejected semantic mutation.');
      } else {
        const conflictNote =
          json.conflictsCreated && json.conflictsCreated.length > 0
            ? ` (${json.conflictsCreated.length} open conflict flagged)`
            : '';
        const supNote =
          json.supersededProps && json.supersededProps.length > 0
            ? ` (${json.supersededProps.length} prior claim superseded)`
            : '';
        setNotice(`Committed Virtual Clock #${json.seq}${conflictNote}${supNote}.`);
        setAsOfSeq(undefined);
        setTextInput('');
      }
      await loadAtlasState(workspaceId, undefined, perspectiveId);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to commit evidence.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStepActiveThread = async () => {
    if (!activeThread || activeThread.messages.length === 0) return;
    const committedIds = new Set((snapshot?.evidence ?? []).map((e) => e.messageId));
    const nextMsg =
      activeThread.messages.find((m) => !committedIds.has(m.id)) ??
      activeThread.messages[snapshot?.virtualClockSeq ?? 0];
    if (!nextMsg) {
      setNotice('All messages in the active thread are already committed to ATLAS.');
      return;
    }
    await handleIngestSingle(nextMsg.sender, nextMsg.text, nextMsg.id, nextMsg.timestamp);
  };

  const handleCreatePerspective = async () => {
    const clean = newPerspectiveInput.trim();
    if (!clean) return;
    setBusyAction('perspective');
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/perspectives`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ perspectiveId: clean, label: clean, kind: 'speaker' }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to create perspective.');
      setPerspectiveId(clean);
      setNewPerspectiveInput('');
      setNotice(`Switched to isolated perspective "${clean}".`);
      await loadAtlasState(workspaceId, asOfSeq, clean);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create perspective.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveConflict = async (
    conflictId: string,
    resolution: 'supersede_a' | 'supersede_b' | 'coexist_perspectives'
  ) => {
    setBusyAction(`resolve-${conflictId}`);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/atlas/${encodeURIComponent(workspaceId)}/conflicts/${encodeURIComponent(conflictId)}/resolve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            resolution,
            note: `Analyst resolved via UI (${resolution})`,
          }),
        }
      );
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to resolve conflict.');
      setNotice(`Resolved conflict ${conflictId} via ${resolution}.`);
      await loadAtlasState(workspaceId, asOfSeq, perspectiveId);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to resolve conflict.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunAgentQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentQuery.trim()) return;
    setBusyAction('query');
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/agent-query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: agentQuery.trim(),
          perspectiveId,
          asOfSeq,
        }),
      });
      const json = (await res.json()) as AgentQueryResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Agent query failed.');
      setAgentResult(json);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Agent query failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyImmutability = async () => {
    setBusyAction('immutability');
    try {
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/verify-immutability`, {
        method: 'POST',
      });
      const json = (await res.json()) as {
        guardEnforced: boolean;
        evidenceCount: number;
        detail: string;
      };
      setDiagnosticsNote(
        `Immutability Guard (${json.guardEnforced ? 'ENFORCED' : 'FAILED'}, ${json.evidenceCount} rows): ${json.detail}`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Immutability check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunRecovery = async () => {
    setBusyAction('recover');
    try {
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/recover`, {
        method: 'POST',
      });
      const json = (await res.json()) as {
        consistent: boolean;
        virtualClockSeq: number;
        reconciledTxIds: string[];
        rolledBackTxIds: string[];
      };
      setDiagnosticsNote(
        `SurrealKV Recovery Check: consistent=${String(json.consistent)}, clock=#${json.virtualClockSeq}, reconciled=${json.reconciledTxIds.length}, rolledBack=${json.rolledBackTxIds.length}`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Recovery check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunReplay = async () => {
    setBusyAction('replay');
    try {
      const targetSeq = asOfSeq ?? snapshot?.virtualClockSeq ?? 0;
      const res = await fetch(`/api/atlas/${encodeURIComponent(workspaceId)}/replay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetSeq }),
      });
      const json = (await res.json()) as {
        replayWorkspaceId?: string;
        snapshot?: AtlasSnapshot;
        error?: string;
      };
      if (!res.ok || !json.snapshot) throw new Error(json.error || 'Replay failed.');
      setDiagnosticsNote(
        `Deterministic Replay up to #${targetSeq}: ${json.snapshot.evidence.length} evidence, ${json.snapshot.entities.length} entities, ${json.snapshot.propositions.length} propositions in "${json.replayWorkspaceId}".`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Replay failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const maxSeq = snapshot?.virtualClockSeq ?? 0;
  const effectiveSeq = asOfSeq ?? maxSeq;
  const isTimeTraveling = asOfSeq !== undefined && asOfSeq < maxSeq;
  const openConflicts = (snapshot?.conflicts ?? []).filter((c) => c.status === 'open');
  const activeProps = (snapshot?.propositions ?? []).filter((p) => p.status !== 'superseded');
  const supersededProps = (snapshot?.propositions ?? []).filter((p) => p.status === 'superseded');

  // Compute deterministic circular coordinates for the SurrealDB metagraph SVG
  const graphLayout = useMemo(() => {
    const ents = snapshot?.entities ?? [];
    const width = 660;
    const height = 370;
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.37;

    const coords: Record<string, { x: number; y: number }> = {};
    ents.forEach((ent, i) => {
      if (ents.length === 1) {
        coords[ent.entityId] = { x: cx, y: cy };
      } else {
        const angle = (i / ents.length) * Math.PI * 2 - Math.PI / 2;
        coords[ent.entityId] = {
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        };
      }
    });
    return { width, height, coords };
  }, [snapshot?.entities]);

  const threadRemainingCount = useMemo(() => {
    if (!activeThread) return 0;
    const committedIds = new Set((snapshot?.evidence ?? []).map((e) => e.messageId));
    return activeThread.messages.filter((m) => !committedIds.has(m.id)).length;
  }, [activeThread, snapshot?.evidence]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-slate-50 overflow-y-auto lg:overflow-hidden">
      {/* Top Virtual Clock & Perspective Control Strip */}
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="flex items-center gap-1.5">
            <label htmlFor="atlas-ws-select" className="text-xs font-medium text-slate-500 whitespace-nowrap">
              Ledger
            </label>
            <select
              id="atlas-ws-select"
              value={workspaceId}
              onChange={(e) => {
                setWorkspaceId(e.target.value);
                setAsOfSeq(undefined);
              }}
              className="px-2 py-1 text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 max-w-[180px]"
            >
              {!workspaces.some((w) => w.workspaceId === workspaceId) && (
                <option value={workspaceId}>{workspaceId}</option>
              )}
              {workspaces.map((w) => (
                <option key={w.workspaceId} value={w.workspaceId}>
                  {w.workspaceId} (#{w.virtualClockSeq})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="atlas-persp-select" className="text-xs font-medium text-slate-500 whitespace-nowrap">
              Perspective
            </label>
            <select
              id="atlas-persp-select"
              value={perspectiveId}
              onChange={(e) => {
                setPerspectiveId(e.target.value);
                setSelectedEntityId(null);
              }}
              className="px-2 py-1 text-xs font-medium text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
            >
              <option value="global">global (Analytical Account)</option>
              <option value="__all__">__all__ (Cross-Perspective)</option>
              {(snapshot?.perspectives ?? [])
                .filter((p) => p.perspectiveId !== 'global')
                .map((p) => (
                  <option key={p.perspectiveId} value={p.perspectiveId}>
                    {p.label}
                  </option>
                ))}
            </select>
          </div>

          {/* Virtual Clock Time-Travel Scrubber */}
          <div className="flex items-center gap-2 border-l border-slate-200 pl-3">
            <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
            <label htmlFor="atlas-clock-slider" className="text-xs font-medium text-slate-600 whitespace-nowrap font-mono tabular-nums">
              Clock #{effectiveSeq}/{maxSeq}
            </label>
            <input
              id="atlas-clock-slider"
              type="range"
              min={0}
              max={Math.max(1, maxSeq)}
              disabled={maxSeq === 0}
              value={effectiveSeq}
              onChange={(e) => {
                const v = Number(e.target.value);
                setAsOfSeq(v >= maxSeq ? undefined : v);
              }}
              className="w-28 accent-blue-600 cursor-pointer"
            />
            {isTimeTraveling && (
              <button
                type="button"
                onClick={() => setAsOfSeq(undefined)}
                className="px-2 py-0.5 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 whitespace-nowrap shrink-0"
              >
                Live (#{maxSeq})
              </button>
            )}
          </div>
        </div>

        {/* Integrity & Diagnostic Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleVerifyImmutability()}
            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Lock className="w-3 h-3 text-slate-600" aria-hidden="true" />
            <span>Immutability Guard</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null || maxSeq === 0}
            onClick={() => void handleRunReplay()}
            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-40"
          >
            <History className="w-3 h-3 text-slate-600" aria-hidden="true" />
            <span>Replay &lt;= #{effectiveSeq}</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleRunRecovery()}
            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Wrench className="w-3 h-3 text-slate-600" aria-hidden="true" />
            <span>Recovery Check</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAtlasState(workspaceId, asOfSeq, perspectiveId)}
            aria-label="Refresh ATLAS state"
            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-300 rounded-md"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {isTimeTraveling && (
        <div className="bg-amber-50 border-b border-amber-200 px-6 py-1.5 text-xs text-amber-900 flex items-center justify-between gap-4 shrink-0">
          <span>
            Historical Inspection Mode: Viewing strictly state &lt;= Virtual Clock #{effectiveSeq}. All evidence, entities, graph edges, and AI queries beyond #{effectiveSeq} are locked out.
          </span>
          <button
            type="button"
            onClick={() => setAsOfSeq(undefined)}
            className="font-semibold underline hover:text-amber-950 whitespace-nowrap shrink-0"
          >
            Return to Latest
          </button>
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="bg-red-50 border-b border-red-200 px-6 py-1.5 text-xs text-red-800 flex items-center justify-between gap-4 shrink-0">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-red-700 hover:underline shrink-0">
            Dismiss
          </button>
        </div>
      )}
      {(notice || diagnosticsNote) && !errorMsg && (
        <div className="bg-slate-100 border-b border-slate-200 px-6 py-1.5 text-xs text-slate-700 flex items-center justify-between gap-4 shrink-0">
          <span>{diagnosticsNote ?? notice}</span>
          <button
            type="button"
            onClick={() => {
              setNotice(null);
              setDiagnosticsNote(null);
            }}
            className="text-slate-500 hover:text-slate-900 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main 3-Pane Intelligence Workbench */}
      <div className="flex-1 flex flex-col lg:flex-row lg:min-h-0 lg:overflow-hidden">
        {/* LEFT PANE: Evidence Ledger & Single-Message Sequencer */}
        <section className="w-full lg:w-[350px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col lg:min-h-0">
          <div className="p-3.5 border-b border-slate-200 space-y-2.5 bg-slate-50/70">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                Immutable Evidence Ledger
              </h2>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {(snapshot?.evidence ?? []).length} committed
              </span>
            </div>

            {activeThread && activeThread.messages.length > 0 && (
              <button
                type="button"
                disabled={busyAction !== null || threadRemainingCount === 0}
                onClick={() => void handleStepActiveThread()}
                className="w-full px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md disabled:opacity-40 whitespace-nowrap"
              >
                {threadRemainingCount > 0
                  ? `Step Active Thread into ATLAS (${threadRemainingCount} remaining)`
                  : `Active Thread Synced to ATLAS`}
              </button>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!textInput.trim()) return;
                void handleIngestSingle(senderInput.trim() || 'Analyst', textInput.trim());
              }}
              className="space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={senderInput}
                  onChange={(e) => setSenderInput(e.target.value)}
                  placeholder="Sender"
                  aria-label="Evidence sender"
                  className="flex-1 min-w-0 px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                />
                <button
                  type="submit"
                  disabled={busyAction !== null || !textInput.trim()}
                  aria-label="Commit evidence message"
                  className="px-3 py-1 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-md inline-flex items-center gap-1 shrink-0"
                >
                  <Send className="w-3 h-3" aria-hidden="true" />
                  <span>Step</span>
                </button>
              </div>
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Commit 1 message to virtual clock..."
                aria-label="Evidence message text"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              />
            </form>

            {/* Quick perspective creator */}
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newPerspectiveInput}
                onChange={(e) => setNewPerspectiveInput(e.target.value)}
                placeholder="New perspective (e.g. witness:alice)"
                aria-label="New perspective ID"
                className="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              />
              <button
                type="button"
                disabled={busyAction !== null || !newPerspectiveInput.trim()}
                onClick={() => void handleCreatePerspective()}
                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center gap-1 disabled:opacity-40 shrink-0"
              >
                <Plus className="w-3 h-3" aria-hidden="true" />
                <span>Perspective</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
            {(snapshot?.evidence ?? []).length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No evidence committed up to Clock #{effectiveSeq}. Commit a message above or step your active OntoThread conversation into ATLAS one message at a time.
              </div>
            ) : (
              (snapshot?.evidence ?? []).map((ev) => {
                const anns = (snapshot?.annotations ?? []).filter((a) => a.evidenceSeq === ev.seq);
                return (
                  <div key={ev.messageId} className="p-3 space-y-1.5 hover:bg-slate-50/70">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                      <span>
                        <strong className="text-slate-900">#{ev.seq}</strong> · {ev.sender}
                      </span>
                      <span>
                        {ev.perspectiveId} · {ev.timestampLabel}
                      </span>
                    </div>
                    <div className="text-xs text-slate-900 leading-relaxed">
                      {renderHighlightedSegments(ev.rawText, anns, selectedAnnId, setSelectedAnnId)}
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                      <span>sha256:{ev.sha256.slice(0, 12)}</span>
                      <span>{anns.length} spans</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* CENTER PANE: SurrealDB Graph & Relationship Wiki + Agent Compiler */}
        <section className="flex-1 flex flex-col min-w-0 lg:min-h-0 bg-slate-50">
          <div className="bg-white border-b border-slate-200 px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-3 sm:gap-4 overflow-x-auto">
              <button
                type="button"
                onClick={() => setCenterMode('graph')}
                className={`py-1 text-xs font-semibold border-b-2 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  centerMode === 'graph'
                    ? 'text-blue-600 border-blue-600'
                    : 'text-slate-600 border-transparent hover:text-slate-900'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Metagraph ({(snapshot?.entities ?? []).length} · {(snapshot?.edges ?? []).length})</span>
              </button>
              <button
                type="button"
                onClick={() => setCenterMode('wiki')}
                className={`py-1 text-xs font-semibold border-b-2 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  centerMode === 'wiki'
                    ? 'text-blue-600 border-blue-600'
                    : 'text-slate-600 border-transparent hover:text-slate-900'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Wiki &amp; Query ({(snapshot?.wikiPages ?? []).length})</span>
              </button>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 whitespace-nowrap">
              Ontology {snapshot?.ontologyVersion ?? 'v1.0.0'}
            </span>
          </div>

          {centerMode === 'graph' ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Graph Canvas */}
              <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
                <svg
                  viewBox={`0 0 ${graphLayout.width} ${graphLayout.height}`}
                  className="w-full h-72 sm:h-80 bg-slate-50/40"
                >
                  {(snapshot?.entities ?? []).length === 0 && (
                    <text
                      x={graphLayout.width / 2}
                      y={graphLayout.height / 2}
                      textAnchor="middle"
                      fontSize="12"
                      fill="#64748B"
                    >
                      No semantic entities committed yet at Clock #{effectiveSeq}
                    </text>
                  )}
                  {(snapshot?.edges ?? []).map((edge, idx) => {
                    const src = graphLayout.coords[edge.sourceEntityId];
                    const tgt = graphLayout.coords[edge.targetEntityId];
                    if (!src || !tgt) return null;
                    const dx = tgt.x - src.x;
                    const dy = tgt.y - src.y;
                    const len = Math.hypot(dx, dy) || 1;
                    const nx = -dy / len;
                    const ny = dx / len;
                    const offsetSign = idx % 2 === 0 ? 1 : -1;
                    const mx = (src.x + tgt.x) / 2 + nx * 12 * offsetSign;
                    const my = (src.y + tgt.y) / 2 + ny * 12 * offsetSign;
                    const strokeColor =
                      edge.status === 'contested'
                        ? '#D97706'
                        : edge.status === 'superseded'
                          ? '#CBD5E1'
                          : '#475569';
                    return (
                      <g key={edge.edgeId}>
                        <line
                          x1={src.x}
                          y1={src.y}
                          x2={tgt.x}
                          y2={tgt.y}
                          stroke={strokeColor}
                          strokeWidth={edge.status === 'superseded' ? 1 : 1.75}
                          strokeDasharray={edge.status === 'contested' ? '5 3' : undefined}
                        />
                        <rect
                          x={mx - 36}
                          y={my - 8}
                          width={72}
                          height={15}
                          rx={3}
                          fill="#FFFFFF"
                          stroke="#E2E8F0"
                        />
                        <text
                          x={mx}
                          y={my + 2}
                          textAnchor="middle"
                          fontSize="9"
                          fill={edge.status === 'contested' ? '#B45309' : '#334155'}
                          fontFamily="monospace"
                        >
                          {edge.predicate}
                        </text>
                      </g>
                    );
                  })}

                  {(snapshot?.entities ?? []).map((ent) => {
                    const pt = graphLayout.coords[ent.entityId];
                    if (!pt) return null;
                    const color = entityColorMap[ent.entityType] ?? '#475569';
                    const isSelected = selectedEntityId === ent.entityId;
                    return (
                      <g
                        key={ent.entityId}
                        onClick={() => setSelectedEntityId(ent.entityId)}
                        className="cursor-pointer"
                      >
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isSelected ? 18 : 14}
                          fill="#FFFFFF"
                          stroke={color}
                          strokeWidth={isSelected ? 3.5 : 2.5}
                        />
                        <text
                          x={pt.x}
                          y={pt.y + 27}
                          textAnchor="middle"
                          fontSize="11"
                          fontWeight={isSelected ? '700' : '600'}
                          fill="#0F172A"
                        >
                          {ent.canonicalName}
                        </text>
                        <text
                          x={pt.x}
                          y={pt.y + 38}
                          textAnchor="middle"
                          fontSize="9"
                          fill="#64748B"
                        >
                          {ent.entityType}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Native SurrealDB Graph Traversal Panel */}
              {traversal && traversal.entity && (
                <div className="bg-white border border-slate-200 rounded-md p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900">
                      SurrealDB Traversal: {traversal.entity.canonicalName} ({traversal.entity.entityType})
                    </h3>
                    <span className="text-[11px] font-mono text-slate-500">
                      {traversal.outgoing.length} out · {traversal.incoming.length} in
                    </span>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-500 uppercase mb-1">Outgoing</div>
                      {traversal.outgoing.length === 0 ? (
                        <div className="text-slate-400">None at Clock #{effectiveSeq}</div>
                      ) : (
                        <ul className="space-y-1 font-mono text-[11px]">
                          {traversal.outgoing.map((o) => (
                            <li key={o.edge.edgeId} className="text-slate-700">
                              --({o.edge.predicate})--&gt; <strong>{o.target.canonicalName}</strong>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] font-semibold text-slate-500 uppercase mb-1">Incoming</div>
                      {traversal.incoming.length === 0 ? (
                        <div className="text-slate-400">None at Clock #{effectiveSeq}</div>
                      ) : (
                        <ul className="space-y-1 font-mono text-[11px]">
                          {traversal.incoming.map((inc) => (
                            <li key={inc.edge.edgeId} className="text-slate-700">
                              <strong>{inc.source.canonicalName}</strong> --({inc.edge.predicate})--&gt;
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Overlapping Color-Coded Annotation Table */}
              <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
                <div className="px-3.5 py-2 border-b border-slate-200 flex items-center justify-between bg-slate-50">
                  <h3 className="text-xs font-semibold text-slate-800">
                    Exact Offset &amp; Overlapping Annotations ({(snapshot?.annotations ?? []).length})
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    {(snapshot?.annotations ?? []).filter((a) => a.overlappingWith.length > 0).length} overlapping spans
                  </span>
                </div>
                <div className="max-h-56 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-1.5 px-3 font-medium">Clock</th>
                        <th className="py-1.5 px-3 font-medium">Exact Span</th>
                        <th className="py-1.5 px-3 font-medium">Class</th>
                        <th className="py-1.5 px-3 font-medium">Offsets</th>
                        <th className="py-1.5 px-3 font-medium">Overlap</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {(snapshot?.annotations ?? []).map((ann) => (
                        <tr
                          key={ann.annotationId}
                          onClick={() => setSelectedAnnId(ann.annotationId)}
                          className={`cursor-pointer hover:bg-slate-50 ${
                            selectedAnnId === ann.annotationId ? 'bg-blue-50/70' : ''
                          }`}
                        >
                          <td className="py-1.5 px-3 text-slate-600">#{ann.evidenceSeq}</td>
                          <td className="py-1.5 px-3 font-sans font-medium text-slate-900">
                            {ann.exactSpan}
                          </td>
                          <td className="py-1.5 px-3 font-sans">
                            <span
                              className="inline-block pl-2 border-l-4 text-slate-800"
                              style={{ borderColor: ann.colorHex }}
                            >
                              {ann.entityType}
                            </span>
                          </td>
                          <td className="py-1.5 px-3 text-slate-500">
                            {ann.startOffset}..{ann.endOffset}
                          </td>
                          <td className="py-1.5 px-3 text-slate-500">
                            {ann.overlappingWith.length > 0 ? `${ann.overlappingWith.length} overlap` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Grounded Agent Query Form */}
              <form
                onSubmit={handleRunAgentQuery}
                className="bg-white border border-slate-200 rounded-md p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="atlas-agent-query" className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                    <span>Query Compiled ATLAS Intelligence (Strictly &lt;= Clock #{effectiveSeq})</span>
                  </label>
                  <span className="text-[11px] font-mono text-slate-500">
                    Perspective: {perspectiveId}
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    id="atlas-agent-query"
                    type="text"
                    value={agentQuery}
                    onChange={(e) => setAgentQuery(e.target.value)}
                    placeholder="Ask about entity status, causal chains, ownership, or contradictions..."
                    className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                  <button
                    type="submit"
                    disabled={busyAction !== null || !agentQuery.trim()}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                  >
                    Compile &amp; Query
                  </button>
                </div>

                {agentResult && (
                  <div className="mt-2 pt-2.5 border-t border-slate-200 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                      <span>Engine: {agentResult.mode}</span>
                      <span>
                        Cutoff #{agentResult.compiled.asOfSeq} · Matched {agentResult.compiled.matchedEntities.length} entities
                      </span>
                    </div>
                    <pre className="text-xs text-slate-800 whitespace-pre-wrap font-sans leading-relaxed bg-slate-50 border border-slate-200 rounded p-3">
                      {agentResult.answer}
                    </pre>
                  </div>
                )}
              </form>

              {/* Continuously Maintained Relationship Wiki Pages */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Compiled Relationship Wiki Pages ({(snapshot?.wikiPages ?? []).length})
                </h3>
                {(snapshot?.wikiPages ?? []).length === 0 ? (
                  <div className="bg-white border border-slate-200 rounded-md p-6 text-center text-xs text-slate-500">
                    Relationship Wiki pages compile automatically as evidence steps through the virtual clock.
                  </div>
                ) : (
                  (snapshot?.wikiPages ?? []).map((wp) => (
                    <div key={wp.pageKey} className="bg-white border border-slate-200 rounded-md p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div>
                          <span
                            className="pl-2 border-l-4 text-sm font-semibold text-slate-900"
                            style={{ borderColor: entityColorMap[wp.entityType] ?? '#475569' }}
                          >
                            {wp.entityLabel}
                          </span>
                          <span className="ml-2 text-xs text-slate-500">{wp.entityType}</span>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {wp.perspectiveId} · compiled@{wp.compiledAtSeq} · cites {wp.evidenceCitations.map((c) => `#${c}`).join(', ')}
                        </span>
                      </div>
                      <pre className="text-xs text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                        {wp.summaryMarkdown}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>

        {/* RIGHT PANE: Propositions, Conflicts, Validators & Versioned Ontology */}
        <aside className="w-full lg:w-[370px] shrink-0 bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col lg:min-h-0">
          <div className="border-b border-slate-200 px-3 flex items-center gap-3 bg-slate-50/70 shrink-0">
            {(
              [
                { id: 'claims', label: `Claims & Conflicts (${openConflicts.length})` },
                { id: 'validators', label: `Validators (${(snapshot?.decisions ?? []).length})` },
                { id: 'ontology', label: 'Ontology' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRightMode(tab.id)}
                className={`py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap ${
                  rightMode === tab.id
                    ? 'text-blue-600 border-blue-600'
                    : 'text-slate-600 border-transparent hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {rightMode === 'claims' && (
              <>
                {openConflicts.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Contradictions ({openConflicts.length})</span>
                    </h3>
                    {openConflicts.map((c) => {
                      const propA = (snapshot?.propositions ?? []).find((p) => p.propId === c.propAId);
                      const propB = (snapshot?.propositions ?? []).find((p) => p.propId === c.propBId);
                      return (
                        <div key={c.conflictId} className="border border-amber-300 bg-amber-50/70 rounded-md p-2.5 space-y-2 text-xs">
                          <div className="flex items-center justify-between font-mono text-[11px] text-amber-900">
                            <span>{c.conflictId}</span>
                            <span>{c.reason}</span>
                          </div>
                          <div className="space-y-1 text-slate-800">
                            <div>
                              <strong>A (#{propA?.evidenceSeq}):</strong> {propA?.claimText ?? c.propAId}
                            </div>
                            <div>
                              <strong>B (#{propB?.evidenceSeq}):</strong> {propB?.claimText ?? c.propBId}
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleResolveConflict(c.conflictId, 'supersede_a')}
                              className="px-2 py-1 text-[11px] font-medium bg-white hover:bg-slate-100 border border-slate-300 rounded"
                            >
                              Keep B (Supersede A)
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleResolveConflict(c.conflictId, 'supersede_b')}
                              className="px-2 py-1 text-[11px] font-medium bg-white hover:bg-slate-100 border border-slate-300 rounded"
                            >
                              Keep A (Supersede B)
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleResolveConflict(c.conflictId, 'coexist_perspectives')}
                              className="px-2 py-1 text-[11px] font-medium bg-white hover:bg-slate-100 border border-slate-300 rounded"
                            >
                              Coexist
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                    Attributed Propositions ({activeProps.length} active/contested · {supersededProps.length} superseded)
                  </h3>
                  {(snapshot?.propositions ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">No propositions committed at Clock #{effectiveSeq}.</p>
                  ) : (
                    (snapshot?.propositions ?? []).map((p) => {
                      const subjName = entityById[p.subjectEntityId]?.canonicalName ?? p.subjectEntityId;
                      return (
                        <div
                          key={p.propId}
                          className={`border rounded-md p-2.5 text-xs space-y-1 ${
                            p.status === 'superseded'
                              ? 'border-slate-200 bg-slate-50 text-slate-500'
                              : p.status === 'contested'
                                ? 'border-amber-300 bg-amber-50/40 text-slate-900'
                                : 'border-slate-200 bg-white text-slate-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-500">
                            <span>
                              {p.status.toUpperCase()} · v{p.interpretationVersion} · {p.perspectiveId}
                            </span>
                            <span>
                              unc {Math.round(p.uncertainty * 100)}% · #{p.evidenceSeq}
                            </span>
                          </div>
                          <div className={p.status === 'superseded' ? 'line-through' : 'font-medium'}>
                            {p.claimText}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400 flex flex-wrap gap-x-2">
                            <span>subj: {subjName}</span>
                            {p.supersedes && <span>supersedes: {p.supersedes}</span>}
                            {p.supersededBy && <span>supersededBy: {p.supersededBy}</span>}
                            {p.dependsOnProps.length > 0 && (
                              <span>deps: {p.dependsOnProps.length}</span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {rightMode === 'validators' && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Deterministic Validator Decisions
                </h3>
                {(snapshot?.decisions ?? []).length === 0 ? (
                  <p className="text-xs text-slate-400">No proposal decisions logged up to Clock #{effectiveSeq}.</p>
                ) : (
                  (snapshot?.decisions ?? []).map((d) => (
                    <div key={d.proposalId} className="border border-slate-200 rounded-md p-2.5 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-semibold text-slate-900">
                          #{d.evidenceSeq} · {d.decision}
                        </span>
                        <span className="text-slate-500">{d.ontologyVersion}</span>
                      </div>
                      <p className="text-slate-600 text-[11px]">{d.decisionReason}</p>
                      <div className="space-y-1 pt-1 border-t border-slate-100">
                        {d.validatorReport.checks.map((chk) => (
                          <div key={chk.name} className="flex items-center justify-between text-[11px] font-mono">
                            <span className="text-slate-700">{chk.name}</span>
                            <span className={chk.passed ? 'text-emerald-700' : 'text-red-700'}>
                              {chk.passed ? 'PASS' : 'FAIL'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {rightMode === 'ontology' && ontology && (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                    <span>Ontology {ontology.version}</span>
                  </h3>
                  <span className="text-[11px] font-mono text-slate-500">
                    schema v{snapshot?.schemaVersion ?? 1}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Entity Classes</div>
                  {ontology.entityTypes.map((et) => (
                    <div
                      key={et.name}
                      className="border border-slate-200 rounded px-2.5 py-1.5 flex items-center justify-between"
                    >
                      <span className="font-medium pl-2 border-l-4" style={{ borderColor: et.colorHex }}>
                        {et.name}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">
                        subClassOf {et.parentClass}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Relation Constraints</div>
                  {ontology.relationTypes.map((rt) => (
                    <div key={rt.name} className="border border-slate-200 rounded px-2.5 py-1.5 space-y-0.5">
                      <div className="flex items-center justify-between font-mono text-[11px] font-semibold text-slate-800">
                        <span>{rt.name}</span>
                        {rt.singleValued && <span className="text-amber-700">singleValued</span>}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {rt.domainClasses.join('|')} -&gt; {rt.rangeClasses.join('|')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
