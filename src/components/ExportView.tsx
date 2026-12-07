import React, { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { exportOntologyCypher } from '../pipeline/cypherExporter';
import { exportOntologyJsonLd, exportOntologyTurtle } from '../pipeline/ontologyEngine';
import type { PipelineState } from '../pipeline/types';

interface ExportViewProps {
  state: PipelineState;
  threadTitle: string;
}

type ExportFormat = 'turtle' | 'jsonld' | 'cypher' | 'rawjson';

export const ExportView: React.FC<ExportViewProps> = ({ state, threadTitle }) => {
  const [format, setFormat] = useState<ExportFormat>('turtle');
  const [copied, setCopied] = useState(false);

  const outputText = useMemo(() => {
    if (format === 'turtle') return exportOntologyTurtle(state);
    if (format === 'jsonld') return exportOntologyJsonLd(state);
    if (format === 'cypher') return exportOntologyCypher(state, threadTitle);
    return JSON.stringify(
      {
        threadTitle,
        processedMessages: state.processedCount,
        classes: Object.values(state.classes),
        predicates: Object.values(state.predicates),
        nodes: Object.values(state.nodes),
        edges: Object.values(state.edges),
      },
      null,
      2
    );
  }, [format, state, threadTitle]);

  const fileExtension =
    format === 'turtle'
      ? 'ttl'
      : format === 'jsonld'
        ? 'jsonld'
        : format === 'cypher'
          ? 'cypher'
          : 'json';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(outputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored silently in restricted frames
    }
  };

  const handleDownload = () => {
    const blob = new Blob([outputText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ontothread-${fileExtension}.${fileExtension}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Export Ontology &amp; Knowledge Graph
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Download or copy the induced OWL/RDFS schema and extracted graph triples in standard semantic formats.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Output'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Download .{fileExtension}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-md w-fit">
          {(
            [
              { id: 'turtle', label: 'Turtle RDF (.ttl)' },
              { id: 'jsonld', label: 'JSON-LD (.jsonld)' },
              { id: 'cypher', label: 'Relate Cypher (.cypher)' },
              { id: 'rawjson', label: 'Graph JSON (.json)' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFormat(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                format === item.id
                  ? 'bg-white text-slate-900 border border-slate-300/80 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 border border-transparent'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <pre
          data-testid="export-preview"
          className="p-4 bg-white border border-slate-200 rounded-md font-mono text-xs text-slate-800 whitespace-pre-wrap break-words leading-relaxed max-h-[560px] overflow-y-auto"
        >
          {outputText}
        </pre>
      </div>
    </div>
  );
};
