import type { ExtractionEngine, PipelineState, ThreadDataset, ThreadMessage } from '../pipeline/types';

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
export const FIRESTORE_SAFE_BYTE_BUDGET = 760_000;

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128);
  if (cleaned && VALID_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `thread-${Date.now()}`;
}

export function clampString(raw: string | undefined | null, maxLen: number, fallback = ''): string {
  const str = (raw ?? fallback).toString();
  return str.length <= maxLen ? str : str.slice(0, maxLen);
}

/**
 * Recursively removes any object keys whose values are `undefined`,
 * normalizes non-finite numbers, and skips undefined array slots so
 * Firestore `setDoc` / `updateDoc` never receives unsupported `undefined` values.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) {
    return null as T;
  }
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as T;
  }
  if (Array.isArray(value)) {
    const cleaned: unknown[] = [];
    for (const item of value) {
      if (item !== undefined) {
        cleaned.push(stripUndefinedDeep(item));
      }
    }
    return cleaned as T;
  }
  if (typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function sanitizeMessagesForFirestore(messages: ThreadMessage[]): ThreadMessage[] {
  return messages.slice(0, 500).map((m, idx) =>
    stripUndefinedDeep({
      id: clampString(m.id || `msg-${idx}`, 128),
      index: typeof m.index === 'number' && Number.isFinite(m.index) ? m.index : idx,
      sender: clampString(m.sender || 'Unknown', 120),
      ...(m.role ? { role: clampString(m.role, 80) } : {}),
      timestamp: clampString(m.timestamp || '', 40),
      text: clampString(m.text, 4000),
    })
  );
}

export function sanitizePipelineStateForFirestore(
  state: PipelineState,
  maxDeltas = 100
): PipelineState {
  // Keep recent deltas bounded to stay well below Firestore 1MB doc limit & 500-item rule limit
  const boundedDeltas = maxDeltas > 0 ? (state.deltas ?? []).slice(-maxDeltas) : [];
  return stripUndefinedDeep({
    nodes: state.nodes ?? {},
    edges: state.edges ?? {},
    classes: state.classes ?? {},
    predicates: state.predicates ?? {},
    deltas: boundedDeltas,
    processedCount: Math.max(0, Math.min(50000, Math.trunc(state.processedCount ?? 0))),
    highlights: state.highlights ?? null,
  });
}

export function buildFirestoreThreadDocPayload(params: {
  ownerId: string;
  threadId: string;
  thread: ThreadDataset;
  state: PipelineState;
  revision: number;
  engine: ExtractionEngine;
}) {
  const title = clampString(params.thread.title.trim() || 'Untitled Thread', 160);
  const domain = clampString(params.thread.domain || 'General', 80);
  const description = clampString(params.thread.description || '', 500);
  const cleanRevision = Math.max(0, Math.trunc(params.revision));
  const cleanEngine: ExtractionEngine = params.engine === 'gemini' ? 'gemini' : 'local';

  let messages = sanitizeMessagesForFirestore(params.thread.messages);
  let pipelineState = sanitizePipelineStateForFirestore(params.state, 100);

  const estimateBytes = (msgs: ThreadMessage[], ps: PipelineState) => {
    const json = JSON.stringify({
      ownerId: params.ownerId,
      threadId: params.threadId,
      title,
      domain,
      description,
      revision: cleanRevision,
      engine: cleanEngine,
      messages: msgs,
      pipelineState: ps,
    });
    return new TextEncoder().encode(json).length;
  };

  if (estimateBytes(messages, pipelineState) > FIRESTORE_SAFE_BYTE_BUDGET) {
    pipelineState = sanitizePipelineStateForFirestore(params.state, 20);
  }
  if (estimateBytes(messages, pipelineState) > FIRESTORE_SAFE_BYTE_BUDGET) {
    pipelineState = sanitizePipelineStateForFirestore(params.state, 0);
  }
  if (estimateBytes(messages, pipelineState) > FIRESTORE_SAFE_BYTE_BUDGET) {
    messages = messages.slice(0, 100);
  }
  if (estimateBytes(messages, pipelineState) > FIRESTORE_SAFE_BYTE_BUDGET) {
    const sortedNodes = Object.values(pipelineState.nodes)
      .sort((a, b) => b.mentionCount - a.mentionCount)
      .slice(0, 600);
    const keptNodeIds = new Set(sortedNodes.map((n) => n.id));
    const compactNodes: Record<string, (typeof sortedNodes)[number]> = {};
    for (const n of sortedNodes) compactNodes[n.id] = n;

    const compactEdges: typeof pipelineState.edges = {};
    let edgeCount = 0;
    for (const edge of Object.values(pipelineState.edges)) {
      if (keptNodeIds.has(edge.sourceId) && keptNodeIds.has(edge.targetId) && edgeCount < 1000) {
        compactEdges[edge.id] = {
          ...edge,
          evidenceSnippets: (edge.evidenceSnippets ?? []).slice(0, 1).map((s) => clampString(s, 200)),
        };
        edgeCount++;
      }
    }
    pipelineState = {
      ...pipelineState,
      nodes: compactNodes,
      edges: compactEdges,
    };
  }

  return {
    ownerId: params.ownerId,
    threadId: params.threadId,
    title,
    domain,
    description,
    revision: cleanRevision,
    engine: cleanEngine,
    messages,
    pipelineState,
  };
}
