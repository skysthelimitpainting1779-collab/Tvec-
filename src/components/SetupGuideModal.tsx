import React, { useEffect } from 'react';
import { CheckCircle2, HelpCircle, X } from 'lucide-react';
import type { SetupHealthStatus } from './WelcomeSetupView';

interface SetupGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  health: SetupHealthStatus;
}

export const SetupGuideModal: React.FC<SetupGuideModalProps> = ({
  isOpen,
  onClose,
  health,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-guide-title"
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl max-h-[90vh] bg-white border border-slate-200 rounded-lg shadow-xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
            <h2 id="setup-guide-title" className="font-display text-base font-bold text-slate-900">
              Quick Guide &amp; Setup Status
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup guide"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-slate-700 leading-relaxed">
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-900">How to use OntoThread in 3 steps</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="font-semibold text-slate-900">1. Add Messages</div>
                <p className="text-slate-600">
                  Click <strong>Upload CSV / Import</strong> to drop in a spreadsheet or paste chat text, or type directly at the bottom of the left panel.
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="font-semibold text-slate-900">2. Process in Order</div>
                <p className="text-slate-600">
                  Use <strong>Step Next</strong> to watch one message at a time, or click <strong>Process All</strong> to extract every node and link at once.
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="font-semibold text-slate-900">3. Explore &amp; Save</div>
                <p className="text-slate-600">
                  Click any circle in the graph to inspect or merge duplicates. Use <strong>Database</strong> to query with Cypher or <strong>Export</strong> to download.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-900">System Readiness</h3>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md bg-white">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">Message Extraction</div>
                  <div className="text-slate-500">
                    {health.geminiConfigured
                      ? 'Gemini AI key detected — AI extraction & Built-in mode both available.'
                      : 'Built-in mode is active. Add GEMINI_API_KEY in Secrets anytime for Gemini AI.'}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{health.geminiConfigured ? 'Gemini Ready' : 'Built-in Ready'}</span>
                </span>
              </div>

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">AI Similarity Search (Embeddings)</div>
                  <div className="text-slate-500">
                    {health.spritesConfigured
                      ? 'Fly.io Sprites token detected — isolated microVM runner ready.'
                      : 'Browser similarity search is active. Add SPRITES_TOKEN in Secrets for Fly.io microVMs.'}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{health.spritesConfigured ? 'Sprites Ready' : 'Browser Ready'}</span>
                </span>
              </div>

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">Relate by Neo4j Graph Database</div>
                  <div className="text-slate-500">
                    Embedded local database saves graphs automatically without external setup.
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Ready</span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
