import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  HardDriveDownload,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { PipelineState } from '../pipeline/types';

interface RelateDbSummary {
  name: string;
  filename: string;
  sizeBytes: number;
  nodeCount: number;
  relationshipCount: number;
  classCount: number;
}

interface RelateSyncResponse {
  database: string;
  nodesCreated: number;
  relationshipsCreated: number;
  classesSynced: number;
  predicatesSynced: number;
  bookmark: string | null;
  elapsedMs: number;
}

interface RelateQueryResponse {
  database: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  counters: Record<string, number>;
  queryType: string;
  elapsedMs: number;
  bookmark: string | null;
}

interface RelateIntrospectionResponse {
  database: string;
  nodeCount: number;
  relationshipCount: number;
  classes: Array<{ name: string; parentClass: string; instanceCount: number }>;
  relationshipTypes: Array<{ type: string; count: number }>;
  sampleNodes: Array<{ id: string; label: string; className: string; mentionCount: number }>;
}

interface RelateDbModalProps {
  isOpen: boolean;
  onClose: () => void;
  state: PipelineState;
  threadTitle: string;
  autoSyncRelate: boolean;
  onToggleAutoSync: (enabled: boolean) => void;
}

type ModalTab = 'databases' | 'cypher' | 'schema';

const PRESET_QUERIES: Array<{ label: string; cypher: string }> = [
  {
    label: 'All Connections',
    cypher:
      'MATCH (a:Entity)-[r]->(b:Entity)\nRETURN a.label AS source, a.className AS sourceClass, type(r) AS predicate, b.label AS target, r.weight AS weight\nORDER BY r.weight DESC\nLIMIT 25',
  },
  {
    label: 'Categories',
    cypher:
      'MATCH (c:OntologyClass)\nRETURN c.name AS className, c.parentClass AS parentClass, c.instanceCount AS instances, c.attributes AS attributes\nORDER BY c.instanceCount DESC',
  },
  {
    label: 'Most Connected',
    cypher:
      'MATCH (n:Entity)-[r]-()\nRETURN n.label AS entity, n.className AS className, count(r) AS degree, n.mentionCount AS mentions\nORDER BY degree DESC\nLIMIT 15',
  },
  {
    label: 'Link Types',
    cypher:
      'MATCH (p:OntologyPredicate)\nRETURN p.name AS predicate, p.relType AS relType, p.domainClasses AS domain, p.rangeClasses AS range, p.usageCount AS uses\nORDER BY p.usageCount DESC',
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (Array.isArray(val)) return val.join(', ') || '[]';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export const RelateDbModal: React.FC<RelateDbModalProps> = ({
  isOpen,
  onClose,
  state,
  threadTitle,
  autoSyncRelate,
  onToggleAutoSync,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('databases');
  const [databases, setDatabases] = useState<RelateDbSummary[]>([]);
  const [selectedDb, setSelectedDb] = useState<string>('ontothread');
  const [newDbName, setNewDbName] = useState('');
  const [replaceExisting, setReplaceExisting] = useState(true);

  const [cypher, setCypher] = useState(PRESET_QUERIES[0].cypher);
  const [queryResult, setQueryResult] = useState<RelateQueryResponse | null>(null);
  const [introspection, setIntrospection] = useState<RelateIntrospectionResponse | null>(null);
  const [syncResult, setSyncResult] = useState<RelateSyncResponse | null>(null);
  const [checkpointNotice, setCheckpointNotice] = useState<string | null>(null);

  const [isLoadingDbs, setIsLoadingDbs] = useState(false);
  const [isCreatingDb, setIsCreatingDb] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRunningQuery, setIsRunningQuery] = useState(false);
  const [isIntrospecting, setIsIntrospecting] = useState(false);
  const [confirmDeleteDb, setConfirmDeleteDb] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchDatabases = async (preferredName?: string) => {
    setIsLoadingDbs(true);
    try {
      const res = await fetch('/api/relate/databases');
      const data = (await res.json().catch(() => ({}))) as {
        databases?: RelateDbSummary[];
        error?: string;
      };
      if (!res.ok || !data.databases) {
        throw new Error(data.error || 'Failed to load Relate databases.');
      }
      setDatabases(data.databases);
      if (preferredName && data.databases.some((d) => d.name === preferredName)) {
        setSelectedDb(preferredName);
      } else if (!data.databases.some((d) => d.name === selectedDb) && data.databases[0]) {
        setSelectedDb(data.databases[0].name);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reach Relate DB server.');
    } finally {
      setIsLoadingDbs(false);
    }
  };

  const fetchIntrospection = async (dbName: string) => {
    setIsIntrospecting(true);
    try {
      const res = await fetch(`/api/relate/introspect?database=${encodeURIComponent(dbName)}`);
      const data = (await res.json().catch(() => ({}))) as RelateIntrospectionResponse & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to introspect database.');
      }
      setIntrospection(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Introspection failed.');
    } finally {
      setIsIntrospecting(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setCheckpointNotice(null);
      setConfirmDeleteDb(null);
      void fetchDatabases();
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

  useEffect(() => {
    if (isOpen && activeTab === 'schema' && selectedDb) {
      void fetchIntrospection(selectedDb);
    }
  }, [isOpen, activeTab, selectedDb, state.processedCount]);

  if (!isOpen) return null;

  const nodeCount = Object.keys(state.nodes).length;
  const edgeCount = Object.keys(state.edges).length;
  const classCount = Object.keys(state.classes).length;

  const handleCreateDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newDbName.trim();
    if (!trimmed) {
      setError('Enter a database name (letters, numbers, hyphens).');
      return;
    }

    setError(null);
    setIsCreatingDb(true);
    try {
      const res = await fetch('/api/relate/databases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        database?: RelateDbSummary;
        error?: string;
      };
      if (!res.ok || !data.database) {
        throw new Error(data.error || 'Failed to create Relate database.');
      }
      setNewDbName('');
      setSyncResult(null);
      await fetchDatabases(data.database.name);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Database creation failed.');
    } finally {
      setIsCreatingDb(false);
    }
  };

  const handleSyncGraph = async () => {
    if (nodeCount === 0 && classCount === 0) {
      setError('Ingest at least one message first so entities and ontology classes exist to persist.');
      return;
    }

    setError(null);
    setCheckpointNotice(null);
    setIsSyncing(true);
    try {
      const res = await fetch('/api/relate/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          database: selectedDb,
          state,
          threadTitle,
          replaceExisting,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as RelateSyncResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to sync graph to Relate.');
      }
      setSyncResult(data);
      await fetchDatabases(selectedDb);
      if (activeTab === 'schema') {
        await fetchIntrospection(selectedDb);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Relate sync failed.');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRunCypher = async (overrideCypher?: string) => {
    const queryText = (overrideCypher ?? cypher).trim();
    if (!queryText) {
      setError('Enter a query to run.');
      return;
    }

    setError(null);
    setIsRunningQuery(true);
    try {
      const res = await fetch('/api/relate/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          database: selectedDb,
          cypher: queryText,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as RelateQueryResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Cypher execution failed.');
      }
      setQueryResult(data);
      const counters = data.counters ?? {};
      if (
        (counters.nodes_created ?? 0) > 0 ||
        (counters.nodes_deleted ?? 0) > 0 ||
        (counters.relationships_created ?? 0) > 0 ||
        (counters.relationships_deleted ?? 0) > 0
      ) {
        void fetchDatabases(selectedDb);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Query failed.');
    } finally {
      setIsRunningQuery(false);
    }
  };

  const handleCheckpoint = async () => {
    setError(null);
    try {
      const res = await fetch('/api/relate/checkpoint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ database: selectedDb }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        database?: string;
        sizeBytes?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Checkpoint failed.');
      }
      setCheckpointNotice(
        `Checkpointed ${data.database}.rl to disk (${formatBytes(data.sizeBytes ?? 0)}).`
      );
      await fetchDatabases(selectedDb);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Checkpoint failed.');
    }
  };

  const handleDeleteDatabase = async (dbName: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/relate/databases/${encodeURIComponent(dbName)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as { deleted?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete database.');
      }
      setConfirmDeleteDb(null);
      const nextPreferred = selectedDb === dbName ? 'ontothread' : selectedDb;
      await fetchDatabases(nextPreferred);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="relate-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-white border border-slate-200 rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 id="relate-modal-title" className="font-display text-base font-bold text-slate-900">
              Saved Graph Database (Relate by Neo4j)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Save your map permanently to a local <code className="font-mono">.rl</code> database and inspect connections with quick preset questions or Cypher.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Relate DB dialog"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-navigation */}
        <div className="px-5 pt-2.5 pb-2 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('databases')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'databases'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Databases &amp; Sync</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cypher')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'cypher'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Cypher Console</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('schema')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'schema'
                  ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Schema &amp; Stored Nodes</span>
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-600 font-mono">
            <span>
              Active: <strong className="text-slate-900">{selectedDb}.rl</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                void fetchDatabases(selectedDb);
                if (activeTab === 'schema') void fetchIntrospection(selectedDb);
              }}
              aria-label="Refresh Relate databases"
              className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingDbs || isIntrospecting ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeTab === 'databases' && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Existing Databases */}
                <div className="border border-slate-200 rounded-md overflow-hidden flex flex-col bg-white">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">Local Relate Stores (.rl)</span>
                    <span className="font-mono text-slate-500 tabular-nums">{databases.length} stores</span>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                    {databases.map((db) => {
                      const isActive = db.name === selectedDb;
                      const isConfirming = confirmDeleteDb === db.name;
                      return (
                        <div
                          key={db.name}
                          className={`px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 transition-colors ${
                            isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDb(db.name);
                              setConfirmDeleteDb(null);
                              setError(null);
                            }}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="font-mono font-semibold text-slate-900 flex items-center gap-2">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  isActive ? 'bg-blue-600' : 'bg-slate-300'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="truncate">{db.filename}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 pl-4">
                              {db.nodeCount} nodes · {db.relationshipCount} rels · {db.classCount} classes
                            </div>
                          </button>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {formatBytes(db.sizeBytes)}
                            </span>
                            {db.name !== 'ontothread' && (
                              isConfirming ? (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteDatabase(db.name)}
                                  aria-label={`Confirm delete ${db.filename}`}
                                  className="px-2 py-0.5 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded"
                                >
                                  Delete?
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDb(db.name)}
                                  aria-label={`Delete ${db.filename}`}
                                  title={`Delete ${db.filename}`}
                                  className="p-1 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Create New DB + Sync Options */}
                <div className="space-y-4">
                  <form
                    onSubmit={(e) => void handleCreateDatabase(e)}
                    className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2.5"
                  >
                    <label
                      htmlFor="new-relate-db-name"
                      className="block text-xs font-semibold text-slate-900"
                    >
                      Create New Relate Database
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="new-relate-db-name"
                        type="text"
                        value={newDbName}
                        onChange={(e) => setNewDbName(e.target.value)}
                        placeholder="e.g. incident-kg"
                        className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                      />
                      <button
                        type="submit"
                        disabled={isCreatingDb || !newDbName.trim()}
                        className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 rounded inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isCreatingDb ? 'Creating...' : 'Create DB'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="p-3.5 bg-white border border-slate-200 rounded-md space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-900">
                        Sync Active Pipeline Graph
                      </div>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                          autoSyncRelate
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {autoSyncRelate ? 'Auto-Sync On' : 'Manual Sync'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      Writes <strong className="text-slate-900">{nodeCount}</strong> entity nodes,{' '}
                      <strong className="text-slate-900">{edgeCount}</strong> relationships, and{' '}
                      <strong className="text-slate-900">{classCount}</strong> ontology classes from{' '}
                      <span className="font-medium text-slate-800">{threadTitle}</span> inside an ACID transaction.
                    </p>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={autoSyncRelate}
                        onChange={(e) => onToggleAutoSync(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                      />
                      <span>Keep ontothread.rl automatically synced on every graph update</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={replaceExisting}
                        onChange={(e) => setReplaceExisting(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <span>Replace existing graph in {selectedDb}.rl before manual sync</span>
                    </label>
                  </div>
                </div>
              </div>

              {syncResult && (
                <div
                  data-testid="relate-sync-banner"
                  className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>
                      Synced to <strong className="font-mono">{syncResult.database}.rl</strong>:{' '}
                      <strong className="font-mono tabular-nums">{syncResult.nodesCreated}</strong> nodes,{' '}
                      <strong className="font-mono tabular-nums">{syncResult.relationshipsCreated}</strong> relationships in{' '}
                      <strong className="font-mono tabular-nums">{syncResult.elapsedMs}ms</strong>.
                    </span>
                  </div>
                  {syncResult.bookmark && (
                    <span className="font-mono text-[11px] text-emerald-700">
                      Bookmark: {syncResult.bookmark}
                    </span>
                  )}
                </div>
              )}
            </>
          )}

          {activeTab === 'cypher' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_QUERIES.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setCypher(preset.cypher);
                      void handleRunCypher(preset.cypher);
                    }}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors ${
                      cypher.trim() === preset.cypher.trim()
                        ? 'bg-blue-50 text-blue-700 border-blue-200'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                <label htmlFor="relate-cypher-editor" className="sr-only">
                  Cypher query editor
                </label>
                <textarea
                  id="relate-cypher-editor"
                  rows={4}
                  value={cypher}
                  onChange={(e) => setCypher(e.target.value)}
                  spellCheck={false}
                  className="w-full p-3 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 leading-relaxed"
                />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-slate-500 font-mono">
                    Target: {selectedDb}.rl
                    {queryResult
                      ? ` · ${queryResult.rows.length} rows · ${queryResult.elapsedMs}ms (${queryResult.queryType})`
                      : ''}
                  </span>
                  <button
                    type="button"
                    disabled={isRunningQuery || !cypher.trim()}
                    onClick={() => void handleRunCypher()}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isRunningQuery ? 'Running...' : 'Run Cypher'}</span>
                  </button>
                </div>
              </div>

              {queryResult && (
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  {queryResult.rows.length === 0 ? (
                    <div className="px-4 py-6 text-xs text-slate-500 text-center bg-white">
                      Query executed cleanly with 0 rows returned.
                      {queryResult.counters.nodes_created > 0 ||
                      queryResult.counters.relationships_created > 0
                        ? ` (${queryResult.counters.nodes_created} nodes created, ${queryResult.counters.relationships_created} relationships created)`
                        : ' If this store is empty, click Sync Graph to Relate DB first.'}
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-64">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                          <tr>
                            {queryResult.columns.map((col) => (
                              <th
                                key={col}
                                className="px-3 py-2 font-mono font-semibold text-slate-700 whitespace-nowrap"
                              >
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {queryResult.rows.map((row, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/70">
                              {queryResult.columns.map((col) => (
                                <td
                                  key={col}
                                  className="px-3 py-2 text-slate-800 font-mono text-[11px] tabular-nums max-w-[260px] truncate"
                                  title={formatCellValue(row[col])}
                                >
                                  {formatCellValue(row[col])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'schema' && (
            <div className="space-y-4">
              <div className="px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-slate-700">
                  <span>
                    Store: <strong className="text-slate-900">{selectedDb}.rl</strong>
                  </span>
                  <span>
                    Nodes: <strong className="text-slate-900">{introspection?.nodeCount ?? 0}</strong>
                  </span>
                  <span>
                    Relationships:{' '}
                    <strong className="text-slate-900">{introspection?.relationshipCount ?? 0}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCheckpoint()}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded inline-flex items-center gap-1.5"
                >
                  <HardDriveDownload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Checkpoint to Disk</span>
                </button>
              </div>

              {checkpointNotice && (
                <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded text-xs text-emerald-800 font-mono">
                  {checkpointNotice}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                    Stored Ontology Classes ({introspection?.classes.length ?? 0})
                  </div>
                  <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                    {!introspection || introspection.classes.length === 0 ? (
                      <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                        No OntologyClass nodes persisted yet.
                      </div>
                    ) : (
                      introspection.classes.map((c) => (
                        <div
                          key={c.name}
                          className="px-3.5 py-2 text-xs flex items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-semibold text-slate-900">{c.name}</span>
                            <span className="text-slate-500 ml-1.5 text-[11px]">
                              subClassOf {c.parentClass}
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                            {c.instanceCount}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                    Stored Relationship Types ({introspection?.relationshipTypes.length ?? 0})
                  </div>
                  <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                    {!introspection || introspection.relationshipTypes.length === 0 ? (
                      <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                        No relationships persisted yet.
                      </div>
                    ) : (
                      introspection.relationshipTypes.map((r) => (
                        <div
                          key={r.type}
                          className="px-3.5 py-2 text-xs flex items-center justify-between gap-2"
                        >
                          <span className="font-mono font-medium text-slate-900">{r.type}</span>
                          <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                            {r.count}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                  Stored :Entity Nodes ({introspection?.sampleNodes.length ?? 0})
                </div>
                <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto">
                  {!introspection || introspection.sampleNodes.length === 0 ? (
                    <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                      Sync the active graph to inspect stored entities in {selectedDb}.rl.
                    </div>
                  ) : (
                    introspection.sampleNodes.map((n) => (
                      <div
                        key={n.id}
                        className="px-3.5 py-2 text-xs flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-slate-900">{n.label}</span>
                          <span className="text-slate-500 ml-2 font-mono text-[11px]">
                            :{n.className}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                          {n.mentionCount} mentions
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="text-xs text-red-700 font-medium bg-red-50 border border-red-200 rounded px-3 py-2"
            >
              {error}
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500 font-mono tabular-nums truncate">
            {selectedDb}.rl · {nodeCount} nodes / {edgeCount} edges in workspace
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isSyncing}
              onClick={() => void handleSyncGraph()}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5"
            >
              <UploadCloud className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isSyncing ? 'Syncing...' : 'Sync Graph to Relate DB'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
