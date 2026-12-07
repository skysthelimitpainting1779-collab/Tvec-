import React, { useEffect, useMemo, useState } from 'react';
import { Send, StepForward } from 'lucide-react';
import type { EntityNode, ThreadMessage } from '../pipeline/types';

interface ThreadStreamPaneProps {
  threadId?: string;
  messages: ThreadMessage[];
  processedCount: number;
  inspectingStep: number | null;
  canInspectSteps?: boolean;
  isProcessingStep: boolean;
  activeProcessingIndex: number | null;
  nodes: Record<string, EntityNode>;
  onSelectStep: (stepCount: number | null) => void;
  onSelectNode: (nodeId: string) => void;
  onStepNext: () => void;
  onAppendMessage: (sender: string, text: string) => void;
}

interface HighlightMatcher {
  regex: RegExp;
  lookup: Map<string, string>;
}

function buildHighlightMatcher(nodes: Record<string, EntityNode>): HighlightMatcher | null {
  const terms: Array<{ term: string; nodeId: string }> = [];
  for (const node of Object.values(nodes)) {
    for (const candidate of [node.label, ...node.aliases]) {
      const clean = candidate.trim();
      if (clean.length >= 3) {
        terms.push({ term: clean, nodeId: node.id });
      }
    }
  }
  if (terms.length === 0) return null;

  terms.sort((a, b) => b.term.length - a.term.length);
  const topTerms = terms.slice(0, 45);
  const lookup = new Map<string, string>();
  const escaped: string[] = [];
  for (const item of topTerms) {
    const lower = item.term.toLowerCase();
    if (!lookup.has(lower)) {
      lookup.set(lower, item.nodeId);
      escaped.push(item.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }
  if (escaped.length === 0) return null;

  return {
    regex: new RegExp(`(${escaped.join('|')})`, 'gi'),
    lookup,
  };
}

function renderMessageWithHighlights(
  text: string,
  matcher: HighlightMatcher | null,
  isIngested: boolean,
  onSelectNode: (nodeId: string) => void
): React.ReactNode {
  if (!isIngested || !matcher) return text;

  const parts = text.split(matcher.regex);
  if (parts.length <= 1) return text;

  return parts.map((part, idx) => {
    const matchedNodeId = matcher.lookup.get(part.toLowerCase());
    if (matchedNodeId) {
      return (
        <button
          key={`${idx}-${part}`}
          type="button"
          onClick={() => onSelectNode(matchedNodeId)}
          title={`Focus ${part} in graph`}
          className="inline bg-blue-50 hover:bg-blue-100 text-blue-900 font-medium px-1 py-0.2 rounded-xs border-b border-blue-400 transition-colors cursor-pointer"
        >
          {part}
        </button>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ThreadStreamPane: React.FC<ThreadStreamPaneProps> = ({
  threadId = 'default',
  messages,
  processedCount,
  inspectingStep,
  canInspectSteps = true,
  isProcessingStep,
  activeProcessingIndex,
  nodes,
  onSelectStep,
  onSelectNode,
  onStepNext,
  onAppendMessage,
}) => {
  const [senderInput, setSenderInput] = useState('');
  const [messageInput, setMessageInput] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [extraBefore, setExtraBefore] = useState(0);
  const [extraAfter, setExtraAfter] = useState(0);

  useEffect(() => {
    setExtraBefore(0);
    setExtraAfter(0);
    setComposerError(null);
  }, [threadId]);

  const highlightMatcher = useMemo(() => buildHighlightMatcher(nodes), [nodes]);

  const effectiveStepCount = inspectingStep ?? processedCount;
  const anchorIdx = Math.max(0, Math.min(messages.length - 1, effectiveStepCount));
  const windowStart = Math.max(0, anchorIdx - 25 - extraBefore);
  const windowEnd = Math.min(messages.length, anchorIdx + 35 + extraAfter);
  const visibleMessages =
    messages.length <= 80 ? messages : messages.slice(windowStart, windowEnd);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanText = messageInput.trim();
    const cleanSender = senderInput.trim() || 'You';
    if (!cleanText) {
      setComposerError('Type a message before adding it to the thread.');
      return;
    }
    setComposerError(null);
    onAppendMessage(cleanSender, cleanText);
    setMessageInput('');
  };

  return (
    <section
      aria-label="Sequential Message Thread"
      className="w-full lg:w-[390px] xl:w-[420px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col min-h-[340px] lg:min-h-0"
    >
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Message Thread</h2>
          <p className="text-xs text-slate-600 tabular-nums">
            {processedCount} of {messages.length} analyzed · click highlighted words to inspect
          </p>
        </div>
        {inspectingStep !== null && inspectingStep < processedCount && (
          <button
            type="button"
            onClick={() => onSelectStep(null)}
            className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors whitespace-nowrap shrink-0"
          >
            Back to Latest ({processedCount})
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {messages.length === 0 ? (
          <div className="p-6 text-center space-y-2">
            <p className="text-xs font-semibold text-slate-800">No messages in this thread yet</p>
            <p className="text-xs text-slate-500 leading-relaxed">
              Type your first message below or click <strong>Upload CSV</strong> above to load your conversation history.
            </p>
          </div>
        ) : (
          <>
            {windowStart > 0 && (
              <div className="px-4 py-2 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">{windowStart} earlier messages hidden</span>
                <button
                  type="button"
                  onClick={() => setExtraBefore((prev) => prev + 50)}
                  className="font-medium text-blue-700 hover:underline"
                >
                  Show 50 earlier
                </button>
              </div>
            )}

            {visibleMessages.map((msg) => {
          const isIngested = msg.index < processedCount;
          const isCurrentlyActive = activeProcessingIndex === msg.index && isProcessingStep;
          const isNextUp = msg.index === processedCount && !isProcessingStep;
          const isInspected = isIngested && msg.index + 1 === effectiveStepCount;

          let statusText = 'Pending';
          let statusClass = 'text-slate-400';
          if (isCurrentlyActive) {
            statusText = 'Extracting';
            statusClass = 'text-blue-600 font-semibold';
          } else if (isIngested) {
            statusText = 'Ingested';
            statusClass = 'text-emerald-700 font-semibold';
          } else if (isNextUp) {
            statusText = 'Next in queue';
            statusClass = 'text-amber-700 font-semibold';
          }

          return (
            <div
              key={msg.id}
              className={`px-4 py-3.5 transition-colors duration-150 ${
                isInspected
                  ? 'bg-blue-50/70'
                  : isNextUp
                    ? 'bg-amber-50/40'
                    : isIngested
                      ? 'bg-white hover:bg-slate-50/70'
                      : 'bg-slate-50/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-1.5 text-xs min-w-0">
                  <span className="font-mono text-slate-500 tabular-nums shrink-0">
                    #{String(msg.index + 1).padStart(2, '0')}
                  </span>
                  <span className="font-semibold text-slate-900 truncate">{msg.sender}</span>
                  {msg.role && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-500 truncate">{msg.role}</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-xs shrink-0">
                  <span className="font-mono text-slate-500 tabular-nums">{msg.timestamp}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className={statusClass}>{statusText}</span>
                </div>
              </div>

              <p
                className={`text-[14px] leading-relaxed ${
                  isIngested || isCurrentlyActive || isNextUp ? 'text-slate-800' : 'text-slate-500'
                }`}
              >
                {renderMessageWithHighlights(msg.text, highlightMatcher, isIngested, onSelectNode)}
              </p>

              {isIngested && canInspectSteps && (
                <div className="mt-2 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() =>
                      onSelectStep(msg.index + 1 === processedCount ? null : msg.index + 1)
                    }
                    className={`text-xs font-medium transition-colors ${
                      isInspected
                        ? 'text-blue-700 underline underline-offset-2'
                        : 'text-slate-500 hover:text-blue-600'
                    }`}
                  >
                    {isInspected ? `Inspecting step ${msg.index + 1}` : `Inspect state at #${msg.index + 1}`}
                  </button>
                </div>
              )}

              {isNextUp && (
                <div className="mt-2.5">
                  <button
                    type="button"
                    onClick={onStepNext}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors"
                  >
                    <StepForward className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Process Message #{msg.index + 1}</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}

            {windowEnd < messages.length && (
              <div className="px-4 py-2.5 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  {messages.length - windowEnd} upcoming messages queued
                </span>
                <button
                  type="button"
                  onClick={() => setExtraAfter((prev) => prev + 50)}
                  className="font-medium text-blue-700 hover:underline"
                >
                  Show 50 more
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Live Thread Composer */}
      <form onSubmit={handleSubmit} className="p-3.5 border-t border-slate-200 bg-slate-50 space-y-2">
        <div className="flex items-center gap-2">
          <label htmlFor="composer-sender" className="sr-only">
            Message sender
          </label>
          <input
            id="composer-sender"
            type="text"
            value={senderInput}
            onChange={(e) => setSenderInput(e.target.value)}
            placeholder="Your name (optional)"
            className="w-40 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
          <span className="text-xs text-slate-600 truncate">Add message to thread</span>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="composer-text" className="sr-only">
            Message text
          </label>
          <input
            id="composer-text"
            type="text"
            value={messageInput}
            onChange={(e) => {
              setMessageInput(e.target.value);
              if (composerError) setComposerError(null);
            }}
            placeholder="Type a message, note, or update to analyze..."
            className="flex-1 min-w-0 px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            disabled={isProcessingStep}
            aria-label="Add and process message"
            className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>

        {composerError && (
          <p role="alert" className="text-xs text-red-600">
            {composerError}
          </p>
        )}
      </form>
    </section>
  );
};
