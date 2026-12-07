import React, { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Cloud,
  Download,
  FileSpreadsheet,
  FileText,
  LogOut,
  MessageSquarePlus,
  Settings2,
} from 'lucide-react';
import { BLANK_CSV_TEMPLATE } from '../pipeline/csvParser';

export interface SetupHealthStatus {
  geminiConfigured: boolean;
  spritesConfigured: boolean;
  relateReady: boolean;
}

interface WelcomeSetupViewProps {
  health: SetupHealthStatus;
  userEmail?: string | null;
  isSigningIn?: boolean;
  onSignInGoogle?: () => void;
  onSignOut?: () => void;
  onOpenCsvImport: () => void;
  onOpenTextImport: () => void;
  onCreateBlankThread: (title: string) => void;
}

export const WelcomeSetupView: React.FC<WelcomeSetupViewProps> = ({
  health,
  userEmail,
  isSigningIn,
  onSignInGoogle,
  onSignOut,
  onOpenCsvImport,
  onOpenTextImport,
  onCreateBlankThread,
}) => {
  const [threadTitle, setThreadTitle] = useState('');
  const [showKeyHelp, setShowKeyHelp] = useState(false);

  const handleDownloadTemplate = () => {
    const blob = new Blob([BLANK_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'messages-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onCreateBlankThread(threadTitle.trim() || 'My Message Thread');
    setThreadTitle('');
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 px-4 sm:px-6 py-8 sm:py-10">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Clear Value Proposition */}
        <div className="space-y-2 max-w-2xl">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Turn any message thread into a live visual map
          </h1>
          <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
            Upload a CSV export, paste a chat or email thread, or type messages one by one.
            OntoThread reads them in order and automatically maps the people, topics, and how everything connects.
          </p>
        </div>

        {/* 3 Clear Ways to Start */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Option 1: Upload CSV */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-md bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
                <FileSpreadsheet className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                1. Upload a CSV file
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Best for Slack, WhatsApp, SMS, or support exports. Columns are matched automatically and replies are stitched in time order.
              </p>
            </div>
            <div className="space-y-2 pt-2">
              <button
                type="button"
                onClick={onOpenCsvImport}
                className="w-full px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Choose CSV File</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="w-full px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download blank CSV template</span>
              </button>
            </div>
          </div>

          {/* Option 2: Paste Messages */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-md bg-slate-100 border border-slate-200 text-slate-800 flex items-center justify-center">
                <FileText className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                2. Paste text or notes
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Copy and paste an email chain, meeting transcript, or chat log. Each line becomes a sequential message step.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenTextImport}
              className="w-full px-4 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <span>Paste Messages</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Option 3: Start Typing Live */}
          <form
            onSubmit={handleCreateSubmit}
            className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center">
                <MessageSquarePlus className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                3. Start typing live
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Create an empty workspace and type or paste messages one by one to watch the map grow in real time.
              </p>
              <div>
                <label htmlFor="welcome-thread-title" className="sr-only">
                  Thread name
                </label>
                <input
                  id="welcome-thread-title"
                  type="text"
                  value={threadTitle}
                  onChange={(e) => setThreadTitle(e.target.value)}
                  placeholder="Name your thread (optional)..."
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <span>Open Blank Workspace</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </form>
        </div>

        {/* Zero-Confusion Setup Checklist */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Ready to use — no setup required
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Everything runs out of the box. Cloud AI and sandbox runners are optional upgrades.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onSignInGoogle && !userEmail && (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={onSignInGoogle}
                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isSigningIn ? 'Signing in...' : 'Sign in with Google'}</span>
                </button>
              )}
              {userEmail && onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md inline-flex items-center gap-1.5 transition-colors"
                >
                  <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Synced as {userEmail}</span>
                  <LogOut className="w-3 h-3 ml-0.5" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowKeyHelp((v) => !v)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showKeyHelp ? 'Hide optional key setup' : 'Optional: Connect API keys'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Message Analysis</span>
              </div>
              <p className="text-slate-600">
                {health.geminiConfigured
                  ? 'Gemini AI is connected and active.'
                  : 'Built-in analyzer is ready (no API key needed).'}
              </p>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Graph Database</span>
              </div>
              <p className="text-slate-600">
                Relate by Neo4j is built in and saves your maps locally.
              </p>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Similarity Search</span>
              </div>
              <p className="text-slate-600">
                {health.spritesConfigured
                  ? 'Fly.io Sprites cloud microVM is connected.'
                  : 'Instant browser vector search works out of the box.'}
              </p>
            </div>
          </div>

          {showKeyHelp && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 space-y-2 leading-relaxed">
              <div className="font-semibold text-slate-900">
                How to enable optional Cloud AI or Fly.io Sprites (2 minutes)
              </div>
              <ol className="list-decimal pl-5 space-y-1">
                <li>
                  Open <strong>Secrets</strong> (environment settings) in your hosting panel.
                </li>
                <li>
                  Add <code className="font-mono bg-white px-1 py-0.5 border border-slate-200 rounded">GEMINI_API_KEY</code> for deeper AI extraction and semantic search.
                </li>
                <li>
                  Add <code className="font-mono bg-white px-1 py-0.5 border border-slate-200 rounded">SPRITES_TOKEN</code> if you want embeddings to run inside an isolated Fly.io Sprite microVM.
                </li>
              </ol>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
