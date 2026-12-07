import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { PipelineState } from '../pipeline/types';

interface GraphExplorerViewProps {
  state: PipelineState;
  onInspectNodeInPipeline: (nodeId: string) => void;
  onInspectEdgeInPipeline: (edgeId: string) => void;
}

export const GraphExplorerView: React.FC<GraphExplorerViewProps> = ({
  state,
  onInspectNodeInPipeline,
  onInspectEdgeInPipeline,
}) => {
  const [subTab, setSubTab] = useState<'nodes' | 'edges'>('nodes');
  const [search, setSearch] = useState('');
  const [selectedClass, setSelectedClass] = useState<string>('all');

  const nodes = useMemo(() => Object.values(state.nodes), [state.nodes]);
  const edges = useMemo(() => Object.values(state.edges), [state.edges]);
  const classNames = useMemo(() => Object.keys(state.classes).sort(), [state.classes]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return nodes.filter((n) => {
      if (selectedClass !== 'all' && n.className !== selectedClass) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        n.className.toLowerCase().includes(q) ||
        n.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [nodes, search, selectedClass]);

  const filteredEdges = useMemo(() => {
    const q = search.trim().toLowerCase();
    return edges.filter((e) => {
      const src = state.nodes[e.sourceId];
      const tgt = state.nodes[e.targetId];
      if (
        selectedClass !== 'all' &&
        src?.className !== selectedClass &&
        tgt?.className !== selectedClass
      ) {
        return false;
      }
      if (!q) return true;
      return (
        e.predicate.toLowerCase().includes(q) ||
        src?.label.toLowerCase().includes(q) ||
        tgt?.label.toLowerCase().includes(q)
      );
    });
  }, [edges, state.nodes, search, selectedClass]);

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Graph Explorer
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Search extracted entity nodes, resolved aliases, and relationship provenance triples.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md self-start">
            <button
              type="button"
              onClick={() => setSubTab('nodes')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                subTab === 'nodes'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Entity Nodes ({nodes.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('edges')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                subTab === 'edges'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Relationship Edges ({edges.length})
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 bg-white p-3 border border-slate-200 rounded-md">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <label htmlFor="explorer-search" className="sr-only">
              Search graph records
            </label>
            <input
              id="explorer-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search entities, aliases, or predicates..."
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="explorer-class-filter" className="text-xs font-medium text-slate-600 whitespace-nowrap">
              Class:
            </label>
            <select
              id="explorer-class-filter"
              value={selectedClass}
              onChange={(e) => setSelectedClass(e.target.value)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
            >
              <option value="all">All Classes</option>
              {classNames.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Data Table */}
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="overflow-x-auto">
            {subTab === 'nodes' ? (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Canonical Label</th>
                    <th className="py-2.5 px-4">Class</th>
                    <th className="py-2.5 px-4">Resolved Aliases</th>
                    <th className="py-2.5 px-4">Properties</th>
                    <th className="py-2.5 px-4 text-right">Mentions</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredNodes.map((node) => (
                    <tr key={node.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">{node.label}</td>
                      <td className="py-2.5 px-4 text-slate-700">{node.className}</td>
                      <td className="py-2.5 px-4 text-slate-500">
                        {node.aliases.length > 0 ? node.aliases.join(', ') : '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {Object.keys(node.properties).length > 0
                          ? Object.entries(node.properties)
                              .map(([k, v]) => `${k}=${v}`)
                              .join(', ')
                          : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                        {node.mentionCount}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectNodeInPipeline(node.id)}
                          className="text-blue-600 hover:text-blue-800 font-medium"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredNodes.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                        No entity nodes found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Predicate</th>
                    <th className="py-2.5 px-4">Target</th>
                    <th className="py-2.5 px-4 text-right">Confidence</th>
                    <th className="py-2.5 px-4 text-right">Steps</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredEdges.map((edge) => (
                    <tr key={edge.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">
                        {state.nodes[edge.sourceId]?.label ?? edge.sourceId}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-blue-700">{edge.predicate}</td>
                      <td className="py-2.5 px-4 font-semibold text-slate-900">
                        {state.nodes[edge.targetId]?.label ?? edge.targetId}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                        {(edge.confidence * 100).toFixed(0)}%
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-500 tabular-nums">
                        {edge.provenanceSteps.map((s) => `#${s + 1}`).join(', ')}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectEdgeInPipeline(edge.id)}
                          className="text-blue-600 hover:text-blue-800 font-medium"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredEdges.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                        No relationship edges found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
