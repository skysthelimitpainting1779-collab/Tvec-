import React, { useEffect, useState } from 'react';
import { GitMerge } from 'lucide-react';
import type { EntityNode, PipelineState, RelationEdge } from '../pipeline/types';

export type InspectorTab = 'ontology' | 'delta' | 'inspector';

interface RightInspectorPaneProps {
  state: PipelineState;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  activeClassFilter: string | null;
  onToggleClassFilter: (className: string) => void;
  onSelectNode: (nodeId: string) => void;
  onMergeNodes: (sourceId: string, targetId: string) => void;
  onReclassifyNode: (nodeId: string, newClass: string) => void;
}

export const RightInspectorPane: React.FC<RightInspectorPaneProps> = ({
  state,
  activeTab,
  onTabChange,
  selectedNodeId,
  selectedEdgeId,
  activeClassFilter,
  onToggleClassFilter,
  onSelectNode,
  onMergeNodes,
  onReclassifyNode,
}) => {
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [customClassInput, setCustomClassInput] = useState('');

  const selectedNode: EntityNode | null = selectedNodeId ? state.nodes[selectedNodeId] ?? null : null;
  const selectedEdge: RelationEdge | null = selectedEdgeId ? state.edges[selectedEdgeId] ?? null : null;

  useEffect(() => {
    setMergeTargetId('');
    setCustomClassInput(selectedNode?.className ?? '');
  }, [selectedNodeId, selectedNode?.className]);

  const classList = Object.values(state.classes).sort((a, b) => b.instanceCount - a.instanceCount);
  const predicateList = Object.values(state.predicates).sort((a, b) => b.usageCount - a.usageCount);
  const latestDelta = state.deltas[state.deltas.length - 1] ?? null;

  return (
    <aside
      aria-label="Ontology and Entity Inspector"
      className="w-full lg:w-[360px] xl:w-[390px] shrink-0 bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col min-h-[320px] lg:min-h-0"
    >
      {/* Segmented Tabs */}
      <div className="px-3 pt-2.5 pb-2 border-b border-slate-200 flex items-center gap-1 bg-slate-50/70">
        {(
          [
            { id: 'ontology', label: `Types (${classList.length})` },
            { id: 'delta', label: 'Last Step' },
            { id: 'inspector', label: 'Details' },
          ] as const
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex-1 px-2.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {activeTab === 'ontology' && (
          <>
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-[13px] font-semibold text-slate-900">
                  Discovered Categories
                </h3>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {classList.length} types
                </span>
              </div>

              {classList.length === 0 ? (
                <p className="text-xs text-slate-500 leading-relaxed">
                  Categories (like Person, Organization, Topic) appear automatically as you process messages.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md overflow-hidden">
                  {classList.map((cls) => {
                    const isNew = state.highlights?.addedClassNames.includes(cls.name);
                    const isFiltered = activeClassFilter === cls.name;
                    return (
                      <button
                        key={cls.name}
                        type="button"
                        onClick={() => onToggleClassFilter(cls.name)}
                        className={`w-full text-left px-3 py-2.5 text-xs space-y-1 transition-colors ${
                          isFiltered ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: cls.colorHex }}
                              aria-hidden="true"
                            />
                            <span className="font-semibold text-[13px] text-slate-900 truncate">
                              {cls.name}
                            </span>
                            <span className="text-slate-500 shrink-0">
                              in {cls.parentClass}
                            </span>
                          </div>
                          <span className="font-mono text-slate-700 tabular-nums shrink-0">
                            {isNew ? 'New · ' : ''}
                            {cls.instanceCount}
                          </span>
                        </div>
                        {cls.attributes.length > 0 && (
                          <div className="text-slate-500 font-mono text-[11px] truncate">
                            fields: {cls.attributes.join(', ')}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-[13px] font-semibold text-slate-900">
                  Connection Types
                </h3>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {predicateList.length} links
                </span>
              </div>

              {predicateList.length === 0 ? (
                <p className="text-xs text-slate-500 leading-relaxed">
                  Relationships discovered between entities appear here automatically.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md overflow-hidden">
                  {predicateList.map((pred) => {
                    const isNew = state.highlights?.addedPredicateNames.includes(pred.name);
                    return (
                      <div key={pred.name} className="px-3 py-2.5 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-blue-700 truncate">
                            {pred.name}
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums shrink-0">
                            {isNew ? 'New · ' : ''}
                            {pred.usageCount}x
                          </span>
                        </div>
                        <div className="text-xs text-slate-600">
                          {pred.domainClasses.join(' | ')} → {pred.rangeClasses.join(' | ')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'delta' && (
          <div className="space-y-4">
            {!latestDelta ? (
              <p className="text-xs text-slate-500 leading-relaxed">
                No messages processed yet. Click Next Message to see what gets extracted on each turn.
              </p>
            ) : (
              <>
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50/70 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">
                      Step #{latestDelta.stepIndex + 1} Extraction
                    </span>
                    <span className="font-mono text-slate-500">
                      {latestDelta.engine === 'gemini' ? 'Gemini 4 Hydrogen' : 'Local Heuristic'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{latestDelta.summary}</p>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-slate-900 mb-2">
                    Entities Resolved ({latestDelta.entities.length})
                  </h4>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                    {latestDelta.entities.map((ent, idx) => {
                      const matchedNode = Object.values(state.nodes).find(
                        (n) =>
                          n.label.toLowerCase() === ent.canonicalName.toLowerCase() ||
                          n.aliases.some((a) => a.toLowerCase() === ent.canonicalName.toLowerCase())
                      );
                      return (
                        <div
                          key={`${ent.canonicalName}-${idx}`}
                          className="px-3 py-2 text-xs flex items-center justify-between gap-2"
                        >
                          {matchedNode ? (
                            <button
                              type="button"
                              onClick={() => {
                                onSelectNode(matchedNode.id);
                                onTabChange('inspector');
                              }}
                              className="font-semibold text-blue-700 hover:underline truncate text-left"
                            >
                              {matchedNode.label}
                            </button>
                          ) : (
                            <span className="font-medium text-slate-900 truncate">
                              {ent.canonicalName}
                            </span>
                          )}
                          <span className="text-slate-500 shrink-0">{ent.className}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-slate-900 mb-2">
                    Relationships Extracted ({latestDelta.relations.length})
                  </h4>
                  {latestDelta.relations.length === 0 ? (
                    <p className="text-xs text-slate-500">No explicit edges extracted on this turn.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                      {latestDelta.relations.map((rel, idx) => (
                        <div key={`${rel.sourceName}-${rel.predicate}-${idx}`} className="px-3 py-2 text-xs space-y-0.5">
                          <div className="font-medium text-slate-900">
                            {rel.sourceName}{' '}
                            <span className="font-mono text-blue-700">{rel.predicate}</span>{' '}
                            {rel.targetName}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            Confidence {(rel.confidence * 100).toFixed(0)}%
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'inspector' && (
          <div className="space-y-4">
            {selectedNode ? (
              <>
                <div className="space-y-1">
                  <div className="text-xs text-slate-500">Selected Entity Node</div>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    {selectedNode.label}
                  </h3>
                  <div className="text-xs text-slate-600 tabular-nums">
                    {selectedNode.className} · Mentions: {selectedNode.mentionCount} · First seen #
                    {selectedNode.firstSeenStep + 1}
                  </div>
                </div>

                {selectedNode.aliases.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-700">Resolved Aliases</div>
                    <p className="text-xs text-slate-600">{selectedNode.aliases.join(' · ')}</p>
                  </div>
                )}

                {Object.keys(selectedNode.properties).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-slate-700">Properties</div>
                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                      {Object.entries(selectedNode.properties).map(([k, v]) => (
                        <div key={k} className="px-3 py-1.5 text-xs flex justify-between gap-2">
                          <span className="font-mono text-slate-500">{k}</span>
                          <span className="text-slate-900 font-medium text-right">{v}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5 pt-2 border-t border-slate-200">
                  <label htmlFor="reclassify-input" className="block text-xs font-semibold text-slate-700">
                    Ontology Class Assignment
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="reclassify-input"
                      type="text"
                      value={customClassInput}
                      onChange={(e) => setCustomClassInput(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => onReclassifyNode(selectedNode.id, customClassInput)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap"
                    >
                      Apply
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-slate-200">
                  <label htmlFor="merge-target-select" className="block text-xs font-semibold text-slate-700">
                    Canonical Entity Merge
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      id="merge-target-select"
                      value={mergeTargetId}
                      onChange={(e) => setMergeTargetId(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    >
                      <option value="">Merge into target node...</option>
                      {Object.values(state.nodes)
                        .filter((n) => n.id !== selectedNode.id)
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.label} ({n.className})
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!mergeTargetId}
                      onClick={() => {
                        if (mergeTargetId) {
                          onMergeNodes(selectedNode.id, mergeTargetId);
                          onSelectNode(mergeTargetId);
                        }
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Merge</span>
                    </button>
                  </div>
                </div>
              </>
            ) : selectedEdge ? (
              <div className="space-y-3">
                <div className="text-xs text-slate-500">Selected Relationship Edge</div>
                <div className="text-sm font-semibold text-slate-900">
                  {state.nodes[selectedEdge.sourceId]?.label ?? selectedEdge.sourceId}{' '}
                  <span className="font-mono text-blue-700">{selectedEdge.predicate}</span>{' '}
                  {state.nodes[selectedEdge.targetId]?.label ?? selectedEdge.targetId}
                </div>
                <div className="text-xs text-slate-600 tabular-nums">
                  Confidence {(selectedEdge.confidence * 100).toFixed(0)}% · Weight {selectedEdge.weight} · Steps{' '}
                  {selectedEdge.provenanceSteps.map((s) => `#${s + 1}`).join(', ')}
                </div>
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-700">Source Evidence</div>
                  {selectedEdge.evidenceSnippets.map((snippet, idx) => (
                    <blockquote
                      key={idx}
                      className="p-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md leading-relaxed"
                    >
                      "{snippet}"
                    </blockquote>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 leading-relaxed">
                Click any node or edge in the knowledge graph (or any highlighted entity in the thread) to inspect provenance, properties, class assignment, or merge duplicate entities.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
