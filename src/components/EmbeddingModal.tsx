import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  buildEmbeddingCorpus,
  computeLocalHashEmbedding,
  projectVectorsTo2D,
  rankQueryMatches,
  rankTopSimilarPairs,
  type EmbeddingCorpusItem,
  type EmbeddingRuntime,
  type EmbeddingScope,
} from '../pipeline/embeddingEngine';
import type { PipelineState, ThreadMessage } from '../pipeline/types';

interface SpriteSummary {
  name: string;
  status: string;
  region: string;
  url: string | null;
  labels: string[];
}

interface SpritesStatusResponse {
  spritesConfigured: boolean;
  geminiConfigured: boolean;
  tokenEnvVar: string | null;
  mcpEndpoint: string;
  sprites: SpriteSummary[];
  error?: string;
}

interface EmbeddingRunResult {
  scope: EmbeddingScope;
  runtime: EmbeddingRuntime;
  dims: number;
  items: EmbeddingCorpusItem[];
  vectors: number[][];
  queryText: string;
  queryVector: number[] | null;
  telemetry: {
    durationMs: number;
    spriteName?: string;
    spriteStatus?: string;
    region?: string;
    createdNew?: boolean;
    tokenEnvVar?: string | null;
    exitCode?: number;
    checkpoint?: string | null;
    model?: string;
    vm?: Record<string, unknown>;
  };
}

interface EmbeddingModalProps {
  isOpen: boolean;
  onClose: () => void;
  state: PipelineState;
  messages: ThreadMessage[];
  threadTitle: string;
  onFocusNode?: (nodeId: string) => void;
}

type ModalTab = 'run' | 'results' | 'cli-mcp';

export const EmbeddingModal: React.FC<EmbeddingModalProps> = ({
  isOpen,
  onClose,
  state,
  messages,
  threadTitle,
  onFocusNode,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('run');
  const [scope, setScope] = useState<EmbeddingScope>('nodes');
  const [runtime, setRuntime] = useState<EmbeddingRuntime>('local-preview');
  const [spriteName, setSpriteName] = useState('ontothread-embed');
  const [createIfMissing, setCreateIfMissing] = useState(true);
  const [createCheckpoint, setCreateCheckpoint] = useState(false);
  const [queryText, setQueryText] = useState('');

  const [status, setStatus] = useState<SpritesStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EmbeddingRunResult | null>(null);
  const [hoveredPointId, setHoveredPointId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const hasPickedDefaultRuntimeRef = useRef(false);

  const corpus = useMemo(
    () => buildEmbeddingCorpus(state, messages, scope),
    [state, messages, scope]
  );

  const fetchStatus = async () => {
    setIsLoadingStatus(true);
    try {
      const res = await fetch('/api/sprites/status');
      const data = (await res.json().catch(() => ({}))) as SpritesStatusResponse;
      if (!res.ok) return;
      setStatus(data);
      if (Array.isArray(data.sprites) && data.sprites.length > 0 && spriteName === 'ontothread-embed') {
        const existing = data.sprites.find((s) => s.name === 'ontothread-embed') ?? data.sprites[0];
        if (existing) setSpriteName(existing.name);
      }
      if (!hasPickedDefaultRuntimeRef.current) {
        hasPickedDefaultRuntimeRef.current = true;
        if (data.spritesConfigured) {
          setRuntime('sprite-vm');
        } else if (data.geminiConfigured) {
          setRuntime('gemini-embedding');
        } else {
          setRuntime('local-preview');
        }
      }
    } catch {
      // Leave status null if network check fails
    } finally {
      setIsLoadingStatus(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setError(null);
      void fetchStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const projectedPoints = useMemo(() => {
    if (!result) return [];
    return projectVectorsTo2D(result.items, result.vectors);
  }, [result]);

  const topPairs = useMemo(() => {
    if (!result) return [];
    return rankTopSimilarPairs(result.items, result.vectors, 10);
  }, [result]);

  const queryMatches = useMemo(() => {
    if (!result || !result.queryVector) return [];
    return rankQueryMatches(result.queryVector, result.items, result.vectors, 8);
  }, [result]);

  if (!isOpen) return null;

  const handleRunEmbeddings = async () => {
    if (corpus.length === 0) {
      setError(
        scope === 'nodes'
          ? 'Ingest at least one message first so canonical entity nodes exist to embed.'
          : 'Load a message thread first to embed sequential turns.'
      );
      return;
    }

    setError(null);
    setIsRunning(true);

    try {
      if (runtime === 'local-preview') {
        const t0 = performance.now();
        const vectors = corpus.map((item) => computeLocalHashEmbedding(item.text, 128));
        const qVec = queryText.trim() ? computeLocalHashEmbedding(queryText.trim(), 128) : null;
        setResult({
          scope,
          runtime: 'local-preview',
          dims: 128,
          items: corpus,
          vectors,
          queryText: queryText.trim(),
          queryVector: qVec,
          telemetry: {
            durationMs: Math.max(1, Math.round(performance.now() - t0)),
            model: 'local-128d-ngram',
          },
        });
        setActiveTab('results');
        return;
      }

      const response = await fetch('/api/sprites/run-embedding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spriteName,
          createIfMissing,
          createCheckpoint,
          runtime,
          items: corpus.map((c) => ({ id: c.id, label: c.label, text: c.text })),
          queryText: queryText.trim(),
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        runtime?: EmbeddingRuntime;
        dims?: number;
        vectors?: number[][];
        queryVector?: number[] | null;
        telemetry?: EmbeddingRunResult['telemetry'];
        error?: string;
      };

      if (!response.ok || !payload.vectors) {
        throw new Error(payload.error || 'Embedding execution failed.');
      }

      setResult({
        scope,
        runtime: payload.runtime ?? runtime,
        dims: payload.dims ?? payload.vectors[0]?.length ?? 0,
        items: corpus,
        vectors: payload.vectors,
        queryText: queryText.trim(),
        queryVector: payload.queryVector ?? null,
        telemetry: payload.telemetry ?? { durationMs: 0 },
      });
      setActiveTab('results');
      if (runtime === 'sprite-vm') {
        void fetchStatus();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to run embedding job.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      setError('Clipboard access was blocked by the browser.');
    }
  };

  const cliSnippet = `# Install Sprites CLI (Fly.io)
curl -fsSL https://sprites.dev/install.sh | bash

# Authenticate using your token in Secrets (SPRITES_TOKEN)
sprite login

# Create & run OntoThread embedding sandbox
sprite create ${spriteName || 'ontothread-embed'}
sprite exec -s ${spriteName || 'ontothread-embed'} -- python3 /tmp/ontothread-run-embed.py
sprite checkpoint create -s ${spriteName || 'ontothread-embed'} -m "OntoThread snapshot"`;

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'fly-sprites': {
          url: 'https://sprites.dev/mcp',
          transport: 'streamable-http',
          defaultSprite: spriteName || 'ontothread-embed',
        },
      },
    },
    null,
    2
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="embedding-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-white border border-slate-200 rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 id="embedding-modal-title" className="font-display text-base font-bold text-slate-900">
              AI Similarity Search &amp; Topic Map
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Group related items in <span className="font-medium text-slate-800">{threadTitle}</span> and search by meaning using your browser, Gemini AI, or a Fly.io Sprite sandbox.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close embedding dialog"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="px-5 pt-2.5 pb-2 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('run')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'run'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Configure &amp; Run</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('results')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'results'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                2D Map &amp; Similarity{result ? ` (${result.items.length})` : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cli-mcp')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'cli-mcp'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>CLI &amp; MCP</span>
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-3 text-xs text-slate-600">
            <span>
              Sprites Secret:{' '}
              <strong className={status?.spritesConfigured ? 'text-emerald-700' : 'text-slate-500'}>
                {status?.spritesConfigured
                  ? `Ready (${status.tokenEnvVar})`
                  : 'Not set'}
              </strong>
            </span>
            <button
              type="button"
              onClick={() => void fetchStatus()}
              aria-label="Refresh Sprites status"
              className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeTab === 'run' && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Corpus Scope */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2.5">
                  <div className="text-xs font-semibold text-slate-900">1. Embedding Target Scope</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setScope('nodes')}
                      className={`px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors ${
                        scope === 'nodes'
                          ? 'bg-white border-blue-600 text-blue-700 shadow-xs'
                          : 'bg-white/70 border-slate-200 text-slate-700 hover:bg-white'
                      }`}
                    >
                      <div className="font-semibold">Entity Nodes</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {Object.keys(state.nodes).length} canonical nodes
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setScope('messages')}
                      className={`px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors ${
                        scope === 'messages'
                          ? 'bg-white border-blue-600 text-blue-700 shadow-xs'
                          : 'bg-white/70 border-slate-200 text-slate-700 hover:bg-white'
                      }`}
                    >
                      <div className="font-semibold">Thread Messages</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {messages.length} sequential turns
                      </div>
                    </button>
                  </div>
                </div>

                {/* Runtime Selector */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2.5">
                  <div className="text-xs font-semibold text-slate-900">2. Where to Run</div>
                  <select
                    id="embedding-runtime-select"
                    aria-label="Execution Runtime"
                    value={runtime}
                    onChange={(e) => {
                      setRuntime(e.target.value as EmbeddingRuntime);
                      setError(null);
                    }}
                    className="w-full px-3 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  >
                    <option value="local-preview">Instant Browser Mode (No Key Needed)</option>
                    <option value="gemini-embedding">Gemini AI Cloud (Requires GEMINI_API_KEY)</option>
                    <option value="sprite-vm">Fly.io Sprite Cloud Sandbox (Requires SPRITES_TOKEN)</option>
                  </select>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    {runtime === 'sprite-vm'
                      ? 'Creates or reuses an isolated Fly.io Sprite microVM via @fly/sprites using your Secrets token.'
                      : runtime === 'gemini-embedding'
                        ? 'Generates semantic vectors using Gemini Embedding 2.'
                        : 'Runs immediately in your browser with zero setup or API keys.'}
                  </p>
                </div>
              </div>

              {/* Sprite Sandbox Config when runtime === 'sprite-vm' */}
              {runtime === 'sprite-vm' && (
                <div className="p-4 border border-slate-200 rounded-md bg-white space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-slate-900">
                        Fly.io Sprite MicroVM Sandbox
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Executes <code className="font-mono">/tmp/ontothread-run-embed.py</code> inside an isolated Linux Sprite via WebSocket exec.
                      </p>
                    </div>
                    {status?.sprites && status.sprites.length > 0 && (
                      <select
                        aria-label="Select existing Sprite"
                        value={
                          status.sprites.some((s) => s.name === spriteName) ? spriteName : ''
                        }
                        onChange={(e) => {
                          if (e.target.value) setSpriteName(e.target.value);
                        }}
                        className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                      >
                        <option value="">Pick existing Sprite ({status.sprites.length})</option>
                        {status.sprites.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name} ({s.status})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div>
                      <label htmlFor="sprite-name-input" className="block text-[11px] font-medium text-slate-600 mb-1">
                        Sprite Name
                      </label>
                      <input
                        id="sprite-name-input"
                        type="text"
                        value={spriteName}
                        onChange={(e) => setSpriteName(e.target.value)}
                        placeholder="ontothread-embed"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-700 py-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={createIfMissing}
                        onChange={(e) => setCreateIfMissing(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <span>Auto-create Sprite if missing</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 py-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={createCheckpoint}
                        onChange={(e) => setCreateCheckpoint(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <span>Snapshot checkpoint after run</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Optional Semantic Query Probe */}
              <div>
                <label htmlFor="embedding-query-input" className="block text-xs font-semibold text-slate-700 mb-1">
                  Search Query (optional)
                </label>
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    id="embedding-query-input"
                    type="text"
                    value={queryText}
                    onChange={(e) => setQueryText(e.target.value)}
                    placeholder="Type any topic or keyword to find closest matches..."
                    className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              {/* Corpus Preview */}
              <div className="border border-slate-200 rounded-md overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900">
                    Prepared Embedding Corpus ({scope === 'nodes' ? 'Canonical Graph Nodes' : 'Thread Messages'})
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">{corpus.length} items</span>
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100">
                  {corpus.length === 0 ? (
                    <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                      No {scope} available yet. Ingest messages in the Pipeline view first.
                    </div>
                  ) : (
                    corpus.map((item) => (
                      <div key={item.id} className="px-3.5 py-2 text-xs flex items-start gap-2.5">
                        <span
                          className="w-2 h-2 rounded-xs mt-1.5 shrink-0"
                          style={{ backgroundColor: item.colorHex }}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900">
                            {item.label}{' '}
                            <span className="font-normal text-slate-500">· {item.category}</span>
                          </div>
                          <div className="text-slate-600 truncate font-mono text-[11px]">{item.text}</div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {activeTab === 'results' && (
            <>
              {!result ? (
                <div className="py-10 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-900">No embedding run yet</p>
                  <p className="text-xs text-slate-500">
                    Choose a runtime in Configure &amp; Run and click Run Embedding Job to project vectors.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Telemetry Strip */}
                  <div className="px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-700">
                      <span>
                        Runtime: <strong className="text-slate-900">{result.runtime}</strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Dimensions: <strong className="text-slate-900">{result.dims}d</strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Vectors: <strong className="text-slate-900">{result.items.length}</strong>
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>
                        Elapsed: <strong className="text-slate-900">{result.telemetry.durationMs}ms</strong>
                      </span>
                      {result.telemetry.spriteName && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span>
                            Sprite: <strong className="text-blue-700">{result.telemetry.spriteName}</strong>
                          </span>
                        </>
                      )}
                    </div>
                    {result.telemetry.checkpoint && (
                      <span className="text-[11px] font-mono text-emerald-700">
                        Checkpoint: {result.telemetry.checkpoint}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* 2D PCA Semantic Scatter Plot */}
                    <div className="border border-slate-200 rounded-md overflow-hidden bg-white flex flex-col">
                      <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900">2D PCA Semantic Projection</span>
                        <span className="text-[11px] text-slate-500">
                          {result.scope === 'nodes' ? 'Click point to inspect node' : 'PC1 × PC2'}
                        </span>
                      </div>
                      <svg
                        viewBox="0 0 420 270"
                        className="w-full h-64 bg-slate-50/40"
                        role="img"
                        aria-label="2D PCA semantic projection of embeddings"
                      >
                        <line x1="210" y1="16" x2="210" y2="254" stroke="#e2e8f0" strokeDasharray="3 3" />
                        <line x1="16" y1="135" x2="404" y2="135" stroke="#e2e8f0" strokeDasharray="3 3" />
                        {(() => {
                          const placedLabels: Array<{ x: number; y: number }> = [];
                          return projectedPoints.map((pt) => {
                            const cx = 210 + pt.x * 155;
                            const cy = 135 - pt.y * 92;
                            const isHovered = hoveredPointId === pt.id;
                            let labelDy = -10;
                            for (const prev of placedLabels) {
                              if (Math.abs(prev.x - cx) < 76 && Math.abs(prev.y - (cy + labelDy)) < 14) {
                                labelDy = labelDy < 0 ? 17 : labelDy + 13;
                              }
                            }
                            placedLabels.push({ x: cx, y: cy + labelDy });

                            return (
                              <g
                                key={pt.id}
                                transform={`translate(${cx}, ${cy})`}
                                className={result.scope === 'nodes' && onFocusNode ? 'cursor-pointer' : ''}
                                onMouseEnter={() => setHoveredPointId(pt.id)}
                                onMouseLeave={() => setHoveredPointId((cur) => (cur === pt.id ? null : cur))}
                                onClick={() => {
                                  if (result.scope === 'nodes' && onFocusNode) {
                                    onFocusNode(pt.id);
                                    onClose();
                                  }
                                }}
                              >
                                <circle
                                  r={isHovered ? 8 : 6}
                                  fill={pt.colorHex}
                                  fillOpacity={0.9}
                                  stroke="#ffffff"
                                  strokeWidth={1.5}
                                />
                                <text
                                  y={labelDy}
                                  textAnchor="middle"
                                  paintOrder="stroke"
                                  stroke="#ffffff"
                                  strokeWidth={3}
                                  className="text-[10px] font-medium"
                                  fill="#0f172a"
                                >
                                  {pt.label.length > 18 ? `${pt.label.slice(0, 16)}..` : pt.label}
                                </text>
                              </g>
                            );
                          });
                        })()}
                      </svg>
                    </div>

                    {/* Semantic Ranking Tables */}
                    <div className="border border-slate-200 rounded-md overflow-hidden flex flex-col">
                      <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900">
                          {queryMatches.length > 0
                            ? `Query Matches: "${result.queryText}"`
                            : 'Nearest Semantic Pairs'}
                        </span>
                        <span className="font-mono text-slate-500">Cosine</span>
                      </div>
                      <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                        {queryMatches.length > 0
                          ? queryMatches.map((m) => (
                              <div
                                key={m.id}
                                className="px-3.5 py-2 text-xs flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900 truncate">
                                    {m.label}{' '}
                                    <span className="font-normal text-slate-500">· {m.category}</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate">{m.snippet}</div>
                                </div>
                                <span className="font-mono font-semibold text-blue-700 tabular-nums shrink-0">
                                  {m.score.toFixed(3)}
                                </span>
                              </div>
                            ))
                          : topPairs.map((pair) => (
                              <div
                                key={`${pair.sourceId}-${pair.targetId}`}
                                className="px-3.5 py-2 text-xs flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 truncate">
                                  <span className="font-semibold text-slate-900">{pair.sourceLabel}</span>
                                  <span className="text-slate-400 mx-1.5">↔</span>
                                  <span className="font-semibold text-slate-900">{pair.targetLabel}</span>
                                </div>
                                <span className="font-mono font-semibold text-slate-700 tabular-nums shrink-0">
                                  {pair.score.toFixed(3)}
                                </span>
                              </div>
                            ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {activeTab === 'cli-mcp' && (
            <div className="space-y-4">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs space-y-1.5">
                <div className="font-semibold text-slate-900">Server Secret &amp; Runtime Status</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                  <div>
                    Sprites Secret:{' '}
                    <strong className={status?.spritesConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                      {status?.spritesConfigured ? `Detected (${status.tokenEnvVar})` : 'Not set in Secrets'}
                    </strong>
                  </div>
                  <div>
                    Gemini Key:{' '}
                    <strong className={status?.geminiConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                      {status?.geminiConfigured ? 'Detected (GEMINI_API_KEY)' : 'Not set in Secrets'}
                    </strong>
                  </div>
                  <div>
                    MCP Endpoint: <strong className="text-slate-900">https://sprites.dev/mcp</strong>
                  </div>
                </div>
                {status?.error && (
                  <p className="text-[11px] text-amber-700 pt-1">API Note: {status.error}</p>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">Fly.io Sprites CLI</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('cli', cliSnippet)}
                      className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-medium"
                    >
                      {copiedKey === 'cli' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'cli' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="p-3 text-[11px] font-mono text-slate-800 bg-white whitespace-pre-wrap break-words leading-relaxed">
                    {cliSnippet}
                  </pre>
                </div>

                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">Sprites MCP Server Config</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('mcp', mcpSnippet)}
                      className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-medium"
                    >
                      {copiedKey === 'mcp' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'mcp' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="p-3 text-[11px] font-mono text-slate-800 bg-white overflow-x-auto leading-relaxed">
                    {mcpSnippet}
                  </pre>
                </div>
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-600 font-medium bg-red-50 border border-red-200 rounded px-3 py-2">
              {error}
            </p>
          )}
        </div>

        {/* Pinned Modal Footer */}
        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {corpus.length} {scope} ready · runtime: {runtime}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isRunning || corpus.length === 0}
              onClick={() => void handleRunEmbeddings()}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isRunning ? 'Running...' : 'Run Embedding Job'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
