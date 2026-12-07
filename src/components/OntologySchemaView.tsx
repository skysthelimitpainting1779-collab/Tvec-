import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { OntologyClass, PipelineState } from '../pipeline/types';

interface OntologySchemaViewProps {
  state: PipelineState;
  onGoToPipeline: () => void;
}

export const OntologySchemaView: React.FC<OntologySchemaViewProps> = ({
  state,
  onGoToPipeline,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  const classList = useMemo(() => Object.values(state.classes), [state.classes]);
  const predicateList = useMemo(() => Object.values(state.predicates), [state.predicates]);

  // Group classes under their inferred parent taxonomy root
  const taxonomyGroups = useMemo(() => {
    const groups: Record<string, OntologyClass[]> = {};
    for (const cls of classList) {
      const parent = cls.parentClass || 'Entity';
      if (!groups[parent]) groups[parent] = [];
      groups[parent].push(cls);
    }
    return Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0]));
  }, [classList]);

  const filteredPredicates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return predicateList;
    return predicateList.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.domainClasses.some((d) => d.toLowerCase().includes(q)) ||
        p.rangeClasses.some((r) => r.toLowerCase().includes(q)) ||
        p.description.toLowerCase().includes(q)
    );
  }, [predicateList, searchQuery]);

  if (classList.length === 0) {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-8">
        <div className="max-w-md text-center space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Ontology schema is empty
          </h2>
          <p className="text-sm text-slate-600">
            Ingest messages in the Pipeline view to automatically induce classes, parent hierarchies, and predicate domain-range schemas.
          </p>
          <button
            type="button"
            onClick={onGoToPipeline}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
          >
            Open Pipeline Workbench
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Auto-Built Ontology Schema
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Induced class taxonomy, attribute signatures, and directed object predicates derived from {state.processedCount} ingested messages.
            </p>
          </div>
          <div className="flex items-center gap-6 text-sm border border-slate-200 bg-white px-4 py-2.5 rounded-md shrink-0">
            <div>
              <div className="text-xs text-slate-500">Taxonomy Roots</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums">
                {taxonomyGroups.length}
              </div>
            </div>
            <div className="h-6 w-px bg-slate-200" aria-hidden="true" />
            <div>
              <div className="text-xs text-slate-500">Classes</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums">
                {classList.length}
              </div>
            </div>
            <div className="h-6 w-px bg-slate-200" aria-hidden="true" />
            <div>
              <div className="text-xs text-slate-500">Predicates</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums">
                {predicateList.length}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Class Taxonomy Tree */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Class Hierarchy</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                subClassOf tree
              </span>
            </div>
            <div className="divide-y divide-slate-200">
              {taxonomyGroups.map(([parentName, children]) => (
                <div key={parentName} className="p-4 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-500">
                    owl:Thing / {parentName}
                  </div>
                  <div className="space-y-2 pl-3 border-l border-slate-200">
                    {children.map((cls) => (
                      <div key={cls.name} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: cls.colorHex }}
                              aria-hidden="true"
                            />
                            <span className="font-semibold text-slate-900 truncate">
                              {cls.name}
                            </span>
                          </div>
                          <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                            {cls.instanceCount} {cls.instanceCount === 1 ? 'node' : 'nodes'} · step #{cls.firstSeenStep + 1}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">{cls.description}</p>
                        {cls.attributes.length > 0 && (
                          <div className="text-xs font-mono text-slate-500">
                            Properties: {cls.attributes.join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Domain-Range Predicate Table */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Object Property Signatures
              </h2>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <label htmlFor="predicate-search" className="sr-only">
                  Filter predicates
                </label>
                <input
                  id="predicate-search"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter predicates or classes..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-blue-600 w-full sm:w-56"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Predicate</th>
                    <th className="py-2.5 px-4">Domain Class</th>
                    <th className="py-2.5 px-4">Range Class</th>
                    <th className="py-2.5 px-4 text-right">Uses</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredPredicates.map((pred) => (
                    <tr key={pred.name} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-medium text-blue-700">{pred.name}</div>
                        <div className="text-slate-500 mt-0.5">{pred.description}</div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-800">
                        {pred.domainClasses.join(', ')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-800">
                        {pred.rangeClasses.join(', ')}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                        {pred.usageCount}
                      </td>
                    </tr>
                  ))}
                  {filteredPredicates.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 px-4 text-center text-slate-500">
                        No predicates match "{searchQuery}".
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
