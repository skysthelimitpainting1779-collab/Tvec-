import React, { useEffect, useRef, useState } from 'react';
import { Bot, Send, Sparkles, Trash2, X } from 'lucide-react';
import type { PipelineState } from '../pipeline/types';

type ChatRole = 'user' | 'model';
type ChatPersona = 'analyst' | 'architect' | 'summarizer';
type ChatModel = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  model?: string;
}

interface GeminiChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  state: PipelineState;
  threadTitle: string;
  totalMessages: number;
}

const STARTER_PROMPTS = [
  'Summarize the main people, systems, and links in this graph.',
  'Which entities appear to be central hubs or bottlenecks?',
  'Suggest any duplicate entities to merge or ontology types to refine.',
];

export const GeminiChatDrawer: React.FC<GeminiChatDrawerProps> = ({
  isOpen,
  onClose,
  state,
  threadTitle,
  totalMessages,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [persona, setPersona] = useState<ChatPersona>('analyst');
  const [model, setModel] = useState<ChatModel>('gemini-4-hydrogen');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const nodeCount = Object.keys(state.nodes).length;
  const edgeCount = Object.keys(state.edges).length;

  const buildContextPayload = () => ({
    threadTitle,
    totalMessages,
    processedCount: state.processedCount,
    classes: Object.values(state.classes).map((c) => ({
      name: c.name,
      parentClass: c.parentClass,
      instanceCount: c.instanceCount,
    })),
    predicates: Object.values(state.predicates).map((p) => ({
      name: p.name,
      usageCount: p.usageCount,
    })),
    nodes: Object.values(state.nodes)
      .sort((a, b) => b.mentionCount - a.mentionCount)
      .slice(0, 35)
      .map((n) => ({
        label: n.label,
        className: n.className,
        mentionCount: n.mentionCount,
      })),
    edges: Object.values(state.edges)
      .slice(0, 40)
      .map((e) => ({
        source: state.nodes[e.sourceId]?.label ?? e.sourceId,
        predicate: e.predicate,
        target: state.nodes[e.targetId]?.label ?? e.targetId,
      })),
  });

  const handleSend = async (overrideText?: string) => {
    const clean = (overrideText ?? input).trim();
    if (!clean || isSending) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: clean,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!overrideText) setInput('');
    setError(null);
    setIsSending(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          persona,
          messages: nextHistory.map((m) => ({ role: m.role, text: m.text })),
          threadContext: buildContextPayload(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        model?: string;
        error?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'Failed to get response from Gemini assistant.');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `model-${Date.now()}`,
          role: 'model',
          text: data.reply!,
          model: data.model ?? model,
        },
      ]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gemini-chat-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-slate-900/35 flex justify-end"
    >
      <div className="w-full max-w-md h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-md bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="gemini-chat-title" className="font-display text-sm font-bold text-slate-900 truncate">
                Gemini Graph Assistant
              </h2>
              <p className="text-[11px] text-slate-500 truncate font-mono tabular-nums">
                {threadTitle} · {nodeCount} nodes · {edgeCount} links
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setError(null);
                }}
                aria-label="Clear chat history"
                title="Clear conversation"
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded-md hover:bg-slate-100"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Gemini assistant"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Role & Model Selector */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 grid grid-cols-2 gap-2 shrink-0">
          <div>
            <label htmlFor="chat-persona-select" className="block text-[11px] font-medium text-slate-600 mb-1">
              Assistant Role
            </label>
            <select
              id="chat-persona-select"
              value={persona}
              onChange={(e) => setPersona(e.target.value as ChatPersona)}
              className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="analyst">Graph Analyst</option>
              <option value="architect">Ontology Architect</option>
              <option value="summarizer">Thread Summarizer</option>
            </select>
          </div>
          <div>
            <label htmlFor="chat-model-select" className="block text-[11px] font-medium text-slate-600 mb-1">
              Gemini Model
            </label>
            <select
              id="chat-model-select"
              value={model}
              onChange={(e) => setModel(e.target.value as ChatModel)}
              className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
              <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite</option>
            </select>
          </div>
        </div>

        {/* Scrollable Message History */}
        <div
          data-testid="gemini-chat-history"
          className="flex-1 overflow-y-auto p-4 space-y-3 bg-white"
        >
          {messages.length === 0 ? (
            <div className="space-y-4 pt-2">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <Bot className="w-4 h-4 text-blue-600" aria-hidden="true" />
                  <span>Ask anything about your live synced graph</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Every reply reads the latest entities, classes, and relationships from{' '}
                  <strong className="text-slate-900">{threadTitle}</strong>.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Suggested questions
                </div>
                {STARTER_PROMPTS.map((promptText) => (
                  <button
                    key={promptText}
                    type="button"
                    onClick={() => void handleSend(promptText)}
                    className="w-full text-left px-3 py-2 text-xs text-slate-700 bg-white hover:bg-blue-50/60 border border-slate-200 hover:border-blue-300 rounded-md transition-colors"
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-900 border border-slate-200'
                  }`}
                >
                  {m.text}
                </div>
                {m.role === 'model' && m.model && (
                  <span className="mt-1 text-[10px] font-mono text-slate-400">{m.model}</span>
                )}
              </div>
            ))
          )}

          {isSending && (
            <div className="flex items-start">
              <div className="px-3.5 py-2.5 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-500">
                Thinking across {nodeCount} nodes and {edgeCount} relationships...
              </div>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2 break-words overflow-hidden"
            >
              {error}
            </p>
          )}
          <div ref={scrollEndRef} />
        </div>

        {/* Prompt Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="p-3.5 border-t border-slate-200 bg-slate-50 flex items-center gap-2 shrink-0"
        >
          <label htmlFor="gemini-chat-input" className="sr-only">
            Ask Gemini assistant
          </label>
          <input
            id="gemini-chat-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about entities, relationships, or ontology..."
            className="flex-1 min-w-0 px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            disabled={isSending || !input.trim()}
            aria-label="Send chat message"
            className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5 shrink-0"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Send</span>
          </button>
        </form>
      </div>
    </div>
  );
};
