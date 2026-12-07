import express, { type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { SpritesClient } from '@fly/sprites';
import type { ParamValue } from '@relate/relate';
import { runLocalExtraction } from '../pipeline/localExtractor.ts';
import type {
  ExtractedEntityCandidate,
  ExtractedRelationCandidate,
  ExtractionDelta,
  ExtractionEngine,
  PipelineState,
  ThreadDataset,
  ThreadMessage,
} from '../pipeline/types.ts';
import { createEmptyPipelineState } from '../pipeline/ontologyEngine.ts';
import { RelateManager, type RelateSyncResponse } from './relateService.ts';
import type { SyncBroadcastEvent } from './syncHub.ts';
import { WorkspaceStore } from './workspaceStore.ts';
import type { AtlasBackend } from '../atlas/atlasStore.ts';
import type {
  EvidenceEntry,
  MutationProposal,
  OntologyVersionSpec,
  PerspectiveRecord,
} from '../atlas/types.ts';

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getSpritesTokenInfo(): { token: string | null; envVar: string | null } {
  const candidates = [
    'SPRITES_TOKEN',
    'SPRITES_API_KEY',
    'SPRITE_API_KEY',
    'SPRITE_TOKEN',
    'SPRITES_KEY',
    'SPRITE_KEY',
    'SPRITES_SECRET',
    'FLY_SPRITES_TOKEN',
    'FLY_SPRITE_TOKEN',
    'FLY_API_TOKEN',
    'FLY_TOKEN',
  ] as const;

  for (const key of candidates) {
    const val = process.env[key]?.trim();
    if (val && val !== 'MY_SPRITES_TOKEN') {
      return { token: val, envVar: key };
    }
  }
  return { token: null, envVar: null };
}

function sanitizeSpriteName(raw?: string): string {
  const cleaned = (raw ?? 'ontothread-embed')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned.length >= 2 ? cleaned : 'ontothread-embed';
}

const SPRITE_EMBEDDING_PY = `
import hashlib, json, math, platform, re, time

t0 = time.time()
with open('/tmp/ontothread-embed-input.json', 'r', encoding='utf-8') as f:
    payload = json.load(f)

dims = int(payload.get('dims', 128))

def embed_text(text):
    vec = [0.0] * dims
    cleaned = re.sub(r'[^a-z0-9\\s_-]+', ' ', (text or '').lower()).strip()
    if not cleaned:
        return vec
    tokens = [t for t in cleaned.split() if t]
    feats = []
    for tok in tokens:
        feats.append('w:' + tok)
        feats.append('w:' + tok)
        if len(tok) >= 3:
            for i in range(len(tok) - 2):
                feats.append('c:' + tok[i:i+3])
    for i in range(len(tokens) - 1):
        feats.append('b:' + tokens[i] + '_' + tokens[i+1])
    for feat in feats:
        digest = hashlib.blake2b(feat.encode('utf-8'), digest_size=8).digest()
        h = int.from_bytes(digest, 'little')
        idx = h % dims
        sign = 1.0 if ((h >> 8) & 1) == 0 else -1.0
        vec[idx] += sign
    mag = math.sqrt(sum(v * v for v in vec))
    if mag > 0:
        vec = [round(v / mag, 6) for v in vec]
    return vec

items = payload.get('items', [])
query_text = (payload.get('queryText') or '').strip()
item_vectors = [embed_text(it.get('text', '')) for it in items]
query_vector = embed_text(query_text) if query_text else None

out = {
    'vectors': item_vectors,
    'queryVector': query_vector,
    'dims': dims,
    'vm': {
        'node': platform.node(),
        'system': platform.system(),
        'machine': platform.machine(),
        'pythonVersion': platform.python_version(),
        'elapsedMs': round((time.time() - t0) * 1000, 2),
        'count': len(item_vectors),
    }
}
print(json.dumps(out))
`.trim();

export interface IngestStepRequest {
  message: ThreadMessage;
  recentMessages?: ThreadMessage[];
  existingNodes?: Array<{ label: string; className: string; aliases: string[] }>;
  existingClasses?: Array<{ name: string; parentClass: string; attributes: string[] }>;
  existingPredicates?: Array<{ name: string; domainClasses: string[]; rangeClasses: string[] }>;
  engine?: ExtractionEngine;
}

interface GeminiExtractionPayload {
  summary?: string;
  entities?: Array<{
    canonicalName: string;
    className: string;
    parentClass?: string;
    classDescription?: string;
    aliases?: string[];
    properties?: Array<{ key: string; value: string }>;
    mentionSpan?: string;
  }>;
  relations?: Array<{
    sourceName: string;
    targetName: string;
    predicate: string;
    predicateDescription?: string;
    inversePredicate?: string;
    confidence?: number;
    evidence?: string;
  }>;
}

function normalizeGeminiApiError(err: unknown): {
  status: number;
  message: string;
  isQuota: boolean;
} {
  const raw = err instanceof Error ? err.message : 'Gemini request failed.';
  let parsedMsg = raw;
  let status = 502;
  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart >= 0) {
      const parsed = JSON.parse(raw.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed?.error?.message) {
        parsedMsg = parsed.error.message.split('\n')[0].trim();
      }
      if (parsed?.error?.code === 429 || parsed?.error?.status === 'RESOURCE_EXHAUSTED') {
        status = 429;
      }
    }
  } catch {
    // Keep trimmed message
  }
  const isQuota = status === 429 || /quota|RESOURCE_EXHAUSTED|rate limit|429/i.test(raw);
  if (isQuota) {
    status = 429;
    parsedMsg =
      'Free-tier daily quota reached for this Gemini model. Switch to Built-in Mode or try again shortly.';
  }
  return { status, message: parsedMsg, isQuota };
}

async function extractWithGemini(
  ai: GoogleGenAI,
  body: IngestStepRequest,
  modelId: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite' = 'gemini-4-hydrogen'
): Promise<ExtractionDelta> {
  const {
    message,
    recentMessages = [],
    existingNodes = [],
    existingClasses = [],
    existingPredicates = [],
  } = body;

  const contextLines = recentMessages
    .slice(-5)
    .map((m) => `[#${m.index + 1} ${m.timestamp}] ${m.sender}${m.role ? ` (${m.role})` : ''}: ${m.text}`)
    .join('\n');

  const prompt = `Analyze the NEXT sequential text message and incrementally update the knowledge graph and ontology.

EXISTING ONTOLOGY CLASSES:
${existingClasses.length ? existingClasses.map((c) => `- ${c.name} (subClassOf ${c.parentClass}, attrs: ${c.attributes.join(', ') || 'none'})`).join('\n') : '(none yet)'}

EXISTING ONTOLOGY PREDICATES:
${existingPredicates.length ? existingPredicates.map((p) => `- ${p.name} (${p.domainClasses.join('|')} -> ${p.rangeClasses.join('|')})`).join('\n') : '(none yet)'}

KNOWN ENTITIES (for canonical entity resolution & alias linking):
${existingNodes.length ? existingNodes.map((n) => `- ${n.label} [${n.className}]${n.aliases.length ? ` aliases: ${n.aliases.join(', ')}` : ''}`).join('\n') : '(none yet)'}

PRIOR CONVERSATION CONTEXT:
${contextLines || '(start of thread)'}

TARGET MESSAGE TO INGEST (#${message.index + 1}):
[${message.timestamp}] ${message.sender}${message.role ? ` (${message.role})` : ''}: ${message.text}

Instructions:
1. Extract all concrete entities (people, services, systems, releases, locations, organizations, documents, incidents, biomarkers, agreements, etc.) mentioned or implied by this message, including the message sender.
2. Reuse exact canonicalName from KNOWN ENTITIES whenever the message refers to an existing entity (including pronouns, shortened names, or alternate phrasing). Add surface forms as aliases.
3. Reuse existing Ontology Classes and snake_case Predicates where semantically appropriate; introduce new PascalCase Ontology Classes (with a general parentClass like Actor, System, Artifact, Event, Place, Asset, Observation) and snake_case Predicates only when genuinely needed.
4. Extract directed relationships (sourceName -> predicate -> targetName) grounded strictly in this message and immediate context. Provide concise 1-sentence summary.`;

  const response = await ai.models.generateContent({
    model: modelId,
    contents: prompt,
    config: {
      systemInstruction:
        'You are a precision knowledge-graph and ontology induction engine. Extract canonical entities, directed relationships, and clean OWL-style class/predicate schemas from sequential chat messages.',
      ...(modelId === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: {
            type: Type.STRING,
            description: 'Concise 1-sentence summary of what this message added or resolved.',
          },
          entities: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                canonicalName: { type: Type.STRING },
                className: { type: Type.STRING },
                parentClass: { type: Type.STRING },
                classDescription: { type: Type.STRING },
                aliases: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                properties: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      key: { type: Type.STRING },
                      value: { type: Type.STRING },
                    },
                  },
                },
                mentionSpan: { type: Type.STRING },
              },
            },
          },
          relations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sourceName: { type: Type.STRING },
                targetName: { type: Type.STRING },
                predicate: { type: Type.STRING },
                predicateDescription: { type: Type.STRING },
                inversePredicate: { type: Type.STRING },
                confidence: { type: Type.NUMBER },
                evidence: { type: Type.STRING },
              },
            },
          },
        },
      },
    },
  });

  const rawJson = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawJson) as GeminiExtractionPayload;

  const entities: ExtractedEntityCandidate[] = (parsed.entities ?? []).map((e) => {
    const propObj: Record<string, string> = {};
    for (const kv of e.properties ?? []) {
      if (kv.key?.trim() && kv.value?.trim()) {
        propObj[kv.key.trim()] = kv.value.trim();
      }
    }
    return {
      canonicalName: e.canonicalName,
      className: e.className || 'Entity',
      parentClass: e.parentClass,
      classDescription: e.classDescription,
      aliases: e.aliases ?? [],
      properties: propObj,
      mentionSpan: e.mentionSpan,
    };
  });

  const relations: ExtractedRelationCandidate[] = (parsed.relations ?? []).map((r) => ({
    sourceName: r.sourceName,
    targetName: r.targetName,
    predicate: r.predicate,
    predicateDescription: r.predicateDescription,
    inversePredicate: r.inversePredicate,
    confidence: typeof r.confidence === 'number' ? Math.min(1, Math.max(0.1, r.confidence)) : 0.85,
    evidence: r.evidence || message.text,
  }));

  return {
    messageId: message.id,
    stepIndex: message.index,
    engine: 'gemini',
    summary:
      parsed.summary?.trim() ||
      `Extracted ${entities.length} entities and ${relations.length} relationships via ${modelId === 'gemini-3.1-flash-lite' ? 'Gemini 3.1 Flash Lite' : 'Gemini 4 Hydrogen'}.`,
    entities,
    relations,
  };
}

export type FreeChatModel = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';
export type ChatPersona = 'analyst' | 'architect' | 'summarizer';

export interface ChatTurnInput {
  role: 'user' | 'model';
  text: string;
}

export interface ChatGraphContext {
  threadTitle?: string;
  totalMessages?: number;
  processedCount?: number;
  classes?: Array<{ name: string; parentClass: string; instanceCount: number }>;
  predicates?: Array<{ name: string; usageCount: number }>;
  nodes?: Array<{ label: string; className: string; mentionCount: number }>;
  edges?: Array<{ source: string; predicate: string; target: string }>;
}

const ALLOWED_FREE_CHAT_MODELS: ReadonlySet<FreeChatModel> = new Set([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);

function buildChatSystemInstruction(persona: ChatPersona, ctx?: ChatGraphContext): string {
  const personaRole =
    persona === 'architect'
      ? 'You are an Ontology Architect helping design clean OWL-style class hierarchies, canonical entity merges, and normalized predicates.'
      : persona === 'summarizer'
        ? 'You are a Thread Summarizer distilling chronological decisions, actors, blockers, and key facts cleanly and concisely.'
        : 'You are a Knowledge Graph Analyst helping users understand entities, paths, clusters, and relationships extracted from their message threads.';

  if (!ctx?.threadTitle) {
    return `${personaRole} Answer clearly, accurately, and concisely in plain English. No thread is currently loaded, so guide the user on what you can analyze once they load or type a thread.`;
  }

  const classSummary = (ctx.classes ?? [])
    .slice(0, 20)
    .map((c) => `${c.name} (subClassOf ${c.parentClass}, ${c.instanceCount})`)
    .join(', ');
  const predSummary = (ctx.predicates ?? [])
    .slice(0, 20)
    .map((p) => `${p.name} (${p.usageCount}x)`)
    .join(', ');
  const nodeSummary = (ctx.nodes ?? [])
    .slice(0, 35)
    .map((n) => `${n.label} [${n.className}, mentions=${n.mentionCount}]`)
    .join('; ');
  const edgeSummary = (ctx.edges ?? [])
    .slice(0, 40)
    .map((e) => `${e.source} --(${e.predicate})--> ${e.target}`)
    .join('; ');

  return `${personaRole}

ACTIVE SYNCHRONIZED GRAPH CONTEXT:
- Thread: "${ctx.threadTitle}" (Analyzed ${ctx.processedCount ?? 0} of ${ctx.totalMessages ?? 0} messages)
- Ontology Classes: ${classSummary || '(none yet)'}
- Relationship Predicates: ${predSummary || '(none yet)'}
- Entities: ${nodeSummary || '(none yet)'}
- Directed Edges: ${edgeSummary || '(none yet)'}

Ground your answers directly in the synchronized graph above when the user asks about the thread, entities, or ontology. If something is missing from the graph, state clearly that it has not been extracted yet.`;
}

export interface CreateAppDependencies {
  relateManager: RelateManager;
  workspaceStore: WorkspaceStore;
  atlasBackend?: AtlasBackend | null;
  geminiClientFactory?: () => GoogleGenAI | null;
  spritesTokenReader?: () => { token: string | null; envVar: string | null };
  onWorkspaceEvent?: (event: SyncBroadcastEvent) => void;
}

export function createApiApp(deps: CreateAppDependencies): express.Express {
  const {
    relateManager,
    workspaceStore,
    atlasBackend = null,
    geminiClientFactory = getGeminiClient,
    spritesTokenReader = getSpritesTokenInfo,
    onWorkspaceEvent,
  } = deps;

  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '25mb' }));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    if ((err as { type?: string })?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload exceeds 25MB limit.' });
      return;
    }
    next(err);
  });

  app.get('/api/health', (_req, res) => {
    const geminiConfigured = Boolean(geminiClientFactory());
    const spritesConfigured = Boolean(spritesTokenReader().token);
    const databases = relateManager.listDatabases();
    const workspaces = workspaceStore.getSnapshot();
    res.json({
      ok: true,
      status: 'healthy',
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      geminiConfigured,
      spritesConfigured,
      relate: {
        ready: true,
        databaseCount: databases.length,
      },
      atlasReady: Boolean(atlasBackend),
      atlas: atlasBackend ? atlasBackend.getConnectionSummary() : null,
      savedWorkspaceCount: Object.keys(workspaces.pipelineStates).length,
    });
  });

  // --- Persistent Workspace Storage Routes (with Auto-Sync to Relate + WS Broadcast) ---
  app.get('/api/workspaces', (_req, res) => {
    res.json(workspaceStore.getSnapshot());
  });

  app.patch('/api/workspaces/preferences', (req, res) => {
    const body = req.body as {
      activeThreadId?: string | null;
      engine?: ExtractionEngine;
      autoSyncRelate?: boolean;
      clientId?: string;
    };
    const snapshot = workspaceStore.savePreferences({
      activeThreadId: body?.activeThreadId,
      engine: body?.engine,
      autoSyncRelate: body?.autoSyncRelate,
    });

    let relateSync: RelateSyncResponse | null = null;
    if (snapshot.autoSyncRelate && snapshot.activeThreadId) {
      const activeState = snapshot.pipelineStates[snapshot.activeThreadId];
      const activeThread = snapshot.threads[snapshot.activeThreadId];
      if (activeState) {
        try {
          relateSync = relateManager.syncState(
            'ontothread',
            activeState,
            activeThread?.title ?? 'Active Thread',
            true
          );
        } catch (err) {
          console.error('Relate auto-sync on preference switch failed:', err);
        }
      }
    }

    const originClientId = req.header('x-client-id') ?? body?.clientId;
    onWorkspaceEvent?.({
      type: 'workspace:prefs',
      activeThreadId: snapshot.activeThreadId,
      engine: snapshot.engine,
      autoSyncRelate: snapshot.autoSyncRelate,
      relateSync,
      originClientId,
    });

    res.json({ ...snapshot, relateSync });
  });

  app.put('/api/workspaces/:threadId', (req, res) => {
    const threadId = req.params.threadId;
    const body = req.body as {
      thread?: ThreadDataset;
      state?: PipelineState;
      activeThreadId?: string;
      engine?: ExtractionEngine;
      autoSyncRelate?: boolean;
      syncRelate?: boolean;
      clientId?: string;
    };
    if (!body?.state || typeof body.state.nodes !== 'object' || typeof body.state.edges !== 'object') {
      res.status(400).json({ error: 'Valid PipelineState is required.' });
      return;
    }
    try {
      const { snapshot, revision } = workspaceStore.saveWorkspace({
        threadId,
        thread: body.thread,
        state: body.state,
        activeThreadId: body.activeThreadId,
        engine: body.engine,
        autoSyncRelate: body.autoSyncRelate,
      });

      let relateSync: RelateSyncResponse | null = null;
      const shouldSyncRelate =
        snapshot.autoSyncRelate &&
        (snapshot.activeThreadId === threadId || body.syncRelate === true);

      if (shouldSyncRelate) {
        try {
          const title =
            body.thread?.title ?? snapshot.threads[threadId]?.title ?? 'Active Thread';
          relateSync = relateManager.syncState('ontothread', body.state, title, true);
        } catch (err) {
          console.error('Relate auto-sync failed:', err);
        }
      }

      const originClientId = req.header('x-client-id') ?? body.clientId;
      onWorkspaceEvent?.({
        type: 'workspace:updated',
        threadId,
        thread: body.thread ?? snapshot.threads[threadId],
        state: body.state,
        activeThreadId: snapshot.activeThreadId,
        engine: snapshot.engine,
        autoSyncRelate: snapshot.autoSyncRelate,
        revision,
        relateSync,
        originClientId,
      });

      res.json({ ...snapshot, revision, relateSync });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to save workspace.';
      res.status(400).json({ error: errMsg });
    }
  });

  app.delete('/api/workspaces/:threadId', (req, res) => {
    const threadId = req.params.threadId;
    const result = workspaceStore.deleteWorkspace(threadId);
    const { snapshot } = result;

    let relateSync: RelateSyncResponse | null = null;
    if (snapshot.autoSyncRelate) {
      try {
        const nextActiveId = snapshot.activeThreadId;
        const nextState = nextActiveId
          ? snapshot.pipelineStates[nextActiveId] ?? createEmptyPipelineState()
          : createEmptyPipelineState();
        const nextTitle = nextActiveId
          ? snapshot.threads[nextActiveId]?.title ?? 'Active Thread'
          : 'Empty Workspace';
        relateSync = relateManager.syncState('ontothread', nextState, nextTitle, true);
      } catch (err) {
        console.error('Relate auto-sync on delete failed:', err);
      }
    }

    const originClientId = req.header('x-client-id');
    onWorkspaceEvent?.({
      type: 'workspace:deleted',
      threadId,
      activeThreadId: snapshot.activeThreadId,
      originClientId,
    });

    res.json({ ...result, relateSync });
  });

  // --- Multi-Turn Gemini Graph Chatbot Route ---
  app.post('/api/chat', async (req, res) => {
    const body = req.body as {
      messages?: ChatTurnInput[];
      model?: string;
      persona?: ChatPersona;
      threadContext?: ChatGraphContext;
    };

    const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
    const cleanedMessages = rawMessages
      .filter(
        (m): m is ChatTurnInput =>
          Boolean(m) &&
          (m.role === 'user' || m.role === 'model') &&
          typeof m.text === 'string' &&
          m.text.trim().length > 0
      )
      .slice(-24);

    if (cleanedMessages.length === 0 || cleanedMessages[cleanedMessages.length - 1].role !== 'user') {
      res.status(400).json({ error: 'A user message is required to continue the conversation.' });
      return;
    }

    const requestedModel = body?.model as FreeChatModel | undefined;
    const selectedModel: FreeChatModel =
      requestedModel && ALLOWED_FREE_CHAT_MODELS.has(requestedModel)
        ? requestedModel
        : 'gemini-4-hydrogen';

    const persona: ChatPersona =
      body?.persona === 'architect' || body?.persona === 'summarizer' ? body.persona : 'analyst';

    const ai = geminiClientFactory();
    if (!ai) {
      res.status(400).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to chat with the Gemini assistant.',
      });
      return;
    }

    const runChatModel = async (modelId: FreeChatModel) => {
      const priorTurns = cleanedMessages.slice(0, -1);
      // Merge consecutive same-role turns and ensure history starts with 'user' per @google/genai Chat contract
      const firstUserIdx = priorTurns.findIndex((t) => t.role === 'user');
      const normalizedHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
      if (firstUserIdx !== -1) {
        for (const turn of priorTurns.slice(firstUserIdx)) {
          const clean = turn.text.trim();
          const last = normalizedHistory[normalizedHistory.length - 1];
          if (last && last.role === turn.role) {
            last.parts[0].text = `${last.parts[0].text}\n\n${clean}`;
          } else {
            normalizedHistory.push({
              role: turn.role,
              parts: [{ text: clean }],
            });
          }
        }
        // History before the latest user message should end on a model turn if possible
        if (normalizedHistory[normalizedHistory.length - 1]?.role === 'user') {
          const danglingUser = normalizedHistory.pop()!;
          const latestTurn = cleanedMessages[cleanedMessages.length - 1];
          const combined = `${danglingUser.parts[0].text}\n\n${latestTurn.text.trim()}`;
          const chat = ai.chats.create({
            model: modelId,
            history: normalizedHistory,
            config: {
              systemInstruction: buildChatSystemInstruction(persona, body?.threadContext),
              ...(modelId === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          });
          return chat.sendMessage({ message: combined });
        }
      }

      const latestTurn = cleanedMessages[cleanedMessages.length - 1];
      const chat = ai.chats.create({
        model: modelId,
        history: normalizedHistory,
        config: {
          systemInstruction: buildChatSystemInstruction(persona, body?.threadContext),
          ...(modelId === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
        },
      });

      return chat.sendMessage({
        message: latestTurn.text.trim(),
      });
    };

    try {
      const response = await runChatModel(selectedModel);
      res.json({
        reply: response.text?.trim() || 'I analyzed your graph context, but returned an empty response.',
        model: selectedModel,
      });
    } catch (err: unknown) {
      const info = normalizeGeminiApiError(err);
      if (info.isQuota && selectedModel === 'gemini-4-hydrogen') {
        try {
          const fallbackResponse = await runChatModel('gemini-3.1-flash-lite');
          res.json({
            reply:
              fallbackResponse.text?.trim() ||
              'I analyzed your graph context, but returned an empty response.',
            model: 'gemini-3.1-flash-lite',
          });
          return;
        } catch (fallbackErr: unknown) {
          const fallbackInfo = normalizeGeminiApiError(fallbackErr);
          console.error('Gemini fallback chat error:', fallbackInfo.message);
          res.status(fallbackInfo.status).json({ error: fallbackInfo.message });
          return;
        }
      }
      console.error('Gemini chat error:', info.message);
      res.status(info.status).json({
        error: info.message,
      });
    }
  });

  // --- Sequential Ingestion Endpoint ---
  app.post('/api/ingest/step', async (req, res) => {
    const body = req.body as IngestStepRequest;
    if (!body?.message?.text?.trim() || !body.message.sender?.trim()) {
      res.status(400).json({ error: 'Invalid message payload: sender and text are required.' });
      return;
    }

    const requestedEngine = body.engine ?? 'gemini';

    if (requestedEngine === 'local') {
      const dummyState: PipelineState = {
        nodes: Object.fromEntries(
          (body.existingNodes ?? []).map((n, i) => [
            `node_existing_${i}`,
            {
              id: `node_existing_${i}`,
              label: n.label,
              className: n.className,
              aliases: n.aliases,
              properties: {},
              firstSeenStep: 0,
              lastSeenStep: 0,
              mentionCount: 1,
              provenanceSteps: [0],
            },
          ])
        ),
        edges: {},
        classes: {},
        predicates: {},
        deltas: [],
        processedCount: 0,
        highlights: null,
      };
      const delta = runLocalExtraction(body.message, dummyState);
      res.json({ delta });
      return;
    }

    const ai = geminiClientFactory();
    if (!ai) {
      res.status(400).json({
        error:
          'GEMINI_API_KEY is not configured in Settings > Secrets. Add your key or switch Mode to Built-in (No Key).',
      });
      return;
    }

    try {
      const delta = await extractWithGemini(ai, body, 'gemini-4-hydrogen');
      res.json({ delta });
    } catch (err: unknown) {
      const info = normalizeGeminiApiError(err);
      if (info.isQuota) {
        try {
          const fallbackDelta = await extractWithGemini(ai, body, 'gemini-3.1-flash-lite');
          res.json({
            delta: fallbackDelta,
            notice: 'Switched to Gemini 3.1 Flash Lite due to free-tier quota limit.',
          });
          return;
        } catch (fallbackErr: unknown) {
          const fallbackInfo = normalizeGeminiApiError(fallbackErr);
          console.error('Gemini fallback extraction error:', fallbackInfo.message);
          res.status(fallbackInfo.status).json({ error: fallbackInfo.message });
          return;
        }
      }
      console.error('Gemini extraction error:', info.message);
      res.status(info.status).json({
        error: info.message,
      });
    }
  });

  // --- Fly.io Sprites & Embedding Runner Endpoints ---
  app.get('/api/sprites/status', async (_req, res) => {
    const { token, envVar } = spritesTokenReader();
    const geminiConfigured = Boolean(geminiClientFactory());
    if (!token) {
      res.json({
        spritesConfigured: false,
        geminiConfigured,
        tokenEnvVar: null,
        mcpEndpoint: 'https://sprites.dev/mcp',
        sprites: [],
      });
      return;
    }

    try {
      const client = new SpritesClient(token, { timeout: 12000 });
      const sprites = await client.listAllSprites();
      res.json({
        spritesConfigured: true,
        geminiConfigured,
        tokenEnvVar: envVar,
        mcpEndpoint: 'https://sprites.dev/mcp',
        sprites: sprites.map((s) => ({
          name: s.name,
          status: s.status ?? 'unknown',
          region: s.primaryRegion ?? 'default',
          url: s.url ?? null,
          labels: s.labels ?? [],
        })),
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to query Fly.io Sprites API.';
      res.json({
        spritesConfigured: true,
        geminiConfigured,
        tokenEnvVar: envVar,
        mcpEndpoint: 'https://sprites.dev/mcp',
        sprites: [],
        error: errMsg,
      });
    }
  });

  app.post('/api/sprites/run-embedding', async (req, res) => {
    const body = req.body as {
      spriteName?: string;
      createIfMissing?: boolean;
      createCheckpoint?: boolean;
      runtime?: 'sprite-vm' | 'gemini-embedding';
      items?: Array<{ id: string; label: string; text: string }>;
      queryText?: string;
    };

    const items = Array.isArray(body?.items) ? body.items : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'At least one entity or message item is required to run embeddings.' });
      return;
    }

    const queryText = body?.queryText?.trim() || '';
    const runtime = body?.runtime ?? 'sprite-vm';

    if (runtime === 'gemini-embedding') {
      const ai = geminiClientFactory();
      if (!ai) {
        res.status(400).json({
          error: 'GEMINI_API_KEY is not configured in Settings > Secrets for Gemini Embedding 2.',
        });
        return;
      }

      try {
        const startedAt = Date.now();
        const contents = items.map((item) => item.text);
        if (queryText) contents.push(queryText);

        const allVectors: number[][] = [];
        const chunkSize = 6;
        for (let i = 0; i < contents.length; i += chunkSize) {
          const slice = contents.slice(i, i + chunkSize);
          const chunkResults = await Promise.all(
            slice.map((text) =>
              ai.models.embedContent({
                model: 'gemini-embedding-2',
                contents: text,
              })
            )
          );
          for (const resItem of chunkResults) {
            allVectors.push(resItem.embeddings?.[0]?.values ?? []);
          }
        }

        const vectors = allVectors.slice(0, items.length);
        const queryVector = queryText ? allVectors[items.length] ?? null : null;

        res.json({
          runtime: 'gemini-embedding',
          dims: vectors[0]?.length ?? 0,
          vectors,
          queryVector,
          telemetry: {
            durationMs: Date.now() - startedAt,
            model: 'gemini-embedding-2',
            count: vectors.length,
          },
        });
        return;
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : 'Gemini Embedding 2 request failed.';
        res.status(502).json({ error: `Gemini Embedding 2 failed: ${errMsg}` });
        return;
      }
    }

    const { token, envVar } = spritesTokenReader();
    if (!token) {
      res.status(400).json({
        error:
          'Fly.io Sprites token not found in Settings > Secrets (expected SPRITES_TOKEN, SPRITES_API_KEY, or FLY_API_TOKEN). Add it in Secrets, or switch runtime to Gemini Embedding 2 or Local Preview.',
      });
      return;
    }

    const spriteName = sanitizeSpriteName(body?.spriteName);
    const createIfMissing = body?.createIfMissing !== false;
    const createCheckpoint = Boolean(body?.createCheckpoint);
    const startedAt = Date.now();

    try {
      const client = new SpritesClient(token, { timeout: 30000 });
      let sprite;
      let createdNew = false;

      try {
        sprite = await client.getSprite(spriteName);
      } catch {
        if (!createIfMissing) {
          res.status(404).json({
            error: `Sprite "${spriteName}" not found. Enable auto-create or pick an existing Sprite.`,
          });
          return;
        }
        sprite = await client.createSprite(spriteName, {
          config: { ramMB: 512, cpus: 1 },
          labels: ['ontothread', 'embeddings'],
          waitForCapacity: true,
        });
        createdNew = true;
      }

      const fsHandle = sprite.filesystem('/tmp');
      await fsHandle.writeFile(
        'ontothread-embed-input.json',
        JSON.stringify({ items, queryText, dims: 128 })
      );
      await fsHandle.writeFile('ontothread-run-embed.py', SPRITE_EMBEDDING_PY);

      const execResult = await sprite.execFile('python3', ['/tmp/ontothread-run-embed.py'], {
        timeout: 25000,
        encoding: 'utf8',
      });

      const stdoutText =
        typeof execResult.stdout === 'string'
          ? execResult.stdout
          : Buffer.from(execResult.stdout).toString('utf8');
      const parsedOut = JSON.parse(stdoutText.trim()) as {
        vectors: number[][];
        queryVector: number[] | null;
        dims: number;
        vm: Record<string, unknown>;
      };

      let checkpointInfo: string | null = null;
      if (createCheckpoint) {
        const cpStream = await sprite.createCheckpoint(
          `OntoThread embedding run (${items.length} items)`
        );
        const logs: string[] = [];
        await cpStream.processAll((msg) => {
          if (msg.data) logs.push(String(msg.data));
        });
        checkpointInfo = logs[logs.length - 1] || 'Checkpoint created';
      }

      res.json({
        runtime: 'sprite-vm',
        dims: parsedOut.dims,
        vectors: parsedOut.vectors,
        queryVector: parsedOut.queryVector,
        telemetry: {
          durationMs: Date.now() - startedAt,
          spriteName: sprite.name,
          spriteStatus: sprite.status ?? 'running',
          region: sprite.primaryRegion ?? 'auto',
          createdNew,
          tokenEnvVar: envVar,
          exitCode: execResult.exitCode,
          stderr: execResult.stderr || '',
          checkpoint: checkpointInfo,
          vm: parsedOut.vm,
        },
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Fly.io Sprite execution failed.';
      res.status(502).json({
        error: `Fly.io Sprite (${spriteName}) execution failed: ${errMsg}`,
      });
    }
  });

  app.post('/api/sprites/checkpoint', async (req, res) => {
    const { token } = spritesTokenReader();
    if (!token) {
      res.status(400).json({ error: 'Sprites token is not configured in Settings > Secrets.' });
      return;
    }

    const body = req.body as { spriteName?: string; comment?: string };
    const spriteName = sanitizeSpriteName(body?.spriteName);
    try {
      const client = new SpritesClient(token, { timeout: 25000 });
      const sprite = client.sprite(spriteName);
      const stream = await sprite.createCheckpoint(body?.comment || 'OntoThread manual checkpoint');
      const messages: string[] = [];
      await stream.processAll((msg) => {
        if (msg.data) messages.push(String(msg.data));
      });
      res.json({ ok: true, spriteName, summary: messages.join('\n') || 'Checkpoint complete.' });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Checkpoint failed.';
      res.status(502).json({ error: errMsg });
    }
  });

  // --- Relate by Neo4j (@relate/relate) Embedded Graph DB Routes ---
  app.get('/api/relate/databases', (_req, res) => {
    try {
      res.json({ databases: relateManager.listDatabases() });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to list Relate databases.';
      res.status(500).json({ error: errMsg });
    }
  });

  app.post('/api/relate/databases', (req, res) => {
    const body = req.body as { name?: string };
    if (!body?.name?.trim()) {
      res.status(400).json({ error: 'Database name is required.' });
      return;
    }
    try {
      const database = relateManager.createDatabase(body.name);
      res.status(201).json({ database });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to create Relate database.';
      res.status(400).json({ error: errMsg });
    }
  });

  app.delete('/api/relate/databases/:name', (req, res) => {
    try {
      const result = relateManager.deleteDatabase(req.params.name);
      res.json(result);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to delete Relate database.';
      res.status(400).json({ error: errMsg });
    }
  });

  app.post('/api/relate/sync', (req, res) => {
    const body = req.body as {
      database?: string;
      state?: PipelineState;
      threadTitle?: string;
      replaceExisting?: boolean;
    };
    if (!body?.state || !body.state.nodes || !body.state.edges) {
      res.status(400).json({ error: 'Valid PipelineState is required to sync into Relate.' });
      return;
    }
    try {
      const result = relateManager.syncState(
        body.database ?? 'ontothread',
        body.state,
        body.threadTitle ?? 'Untitled Thread',
        body.replaceExisting !== false
      );
      onWorkspaceEvent?.({
        type: 'relate:synced',
        syncResult: result,
      });
      res.json(result);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to sync graph to Relate DB.';
      res.status(500).json({ error: errMsg });
    }
  });

  app.post('/api/relate/query', (req, res) => {
    const body = req.body as {
      database?: string;
      cypher?: string;
      params?: Record<string, ParamValue>;
    };
    if (!body?.cypher?.trim()) {
      res.status(400).json({ error: 'Cypher query cannot be empty.' });
      return;
    }
    try {
      const result = relateManager.executeQuery(
        body.database ?? 'ontothread',
        body.cypher,
        body.params ?? {}
      );
      res.json(result);
    } catch (err: unknown) {
      const maybeCode = (err as { code?: string })?.code;
      const errMsg = err instanceof Error ? err.message : 'Cypher execution error.';
      res.status(400).json({
        error: maybeCode ? `[${maybeCode}] ${errMsg}` : errMsg,
      });
    }
  });

  app.get('/api/relate/introspect', (req, res) => {
    const database = typeof req.query.database === 'string' ? req.query.database : 'ontothread';
    try {
      res.json(relateManager.introspect(database));
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to introspect Relate DB.';
      res.status(500).json({ error: errMsg });
    }
  });

  app.post('/api/relate/checkpoint', (req, res) => {
    const body = req.body as { database?: string };
    try {
      const result = relateManager.checkpoint(body?.database ?? 'ontothread');
      res.json(result);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Checkpoint failed.';
      res.status(500).json({ error: errMsg });
    }
  });

  // --- ATLAS Multitemporal Multi-Perspective Relationship Intelligence (SurrealDB) ---
  const requireAtlas = (_req: Request, res: Response): AtlasBackend | null => {
    if (!atlasBackend) {
      res.status(503).json({ error: 'ATLAS SurrealDB backend is not initialized.' });
      return null;
    }
    return atlasBackend;
  };

  const parseOptionalSeq = (raw: unknown): number | undefined => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
      throw new Error('asOfSeq must be a non-negative integer.');
    }
    return num;
  };

  const sanitizeWorkspaceParam = (raw: string): string => {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 96);
    if (!cleaned) throw new Error('Invalid workspaceId.');
    return cleaned;
  };

  app.get('/api/atlas/workspaces', async (_req, res) => {
    const atlas = requireAtlas(_req, res);
    if (!atlas) return;
    try {
      const workspaces = await atlas.listWorkspaces();
      res.json({ workspaces });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list ATLAS workspaces.' });
    }
  });

  app.get('/api/atlas/:workspaceId/state', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const asOfSeq = parseOptionalSeq(req.query.asOfSeq);
      const perspectiveId =
        typeof req.query.perspectiveId === 'string' && req.query.perspectiveId.trim()
          ? req.query.perspectiveId.trim()
          : 'global';
      const snapshot = await atlas.getStateAsOf(workspaceId, asOfSeq, perspectiveId);
      const ontology = await atlas.getOntologyVersion(workspaceId, snapshot.ontologyVersion);
      res.json({ snapshot, ontology });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch ATLAS state.' });
    }
  });

  app.post('/api/atlas/:workspaceId/ingest', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as {
        messageId?: string;
        sender?: string;
        role?: string;
        timestampLabel?: string;
        rawText?: string;
        threadId?: string;
        perspectiveId?: string;
        ontologyVersion?: string;
        clientId?: string;
      };
      if (!body?.sender?.trim() || !body?.rawText?.trim()) {
        res.status(400).json({ error: 'sender and rawText are required for ATLAS single-message ingestion.' });
        return;
      }
      const messageId =
        body.messageId?.trim() || `atlas_msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const outcome = await atlas.ingestEvidence({
        workspaceId,
        messageId,
        sender: body.sender.trim(),
        role: body.role?.trim() || undefined,
        timestampLabel: body.timestampLabel?.trim() || new Date().toTimeString().slice(0, 5),
        rawText: body.rawText.trim(),
        threadId: body.threadId?.trim() || 'default',
        perspectiveId: body.perspectiveId?.trim() || 'global',
        ontologyVersion: body.ontologyVersion?.trim() || undefined,
      });

      const originClientId = req.header('x-client-id') ?? body.clientId;
      if (outcome.accepted) {
        onWorkspaceEvent?.({
          type: 'atlas:updated',
          workspaceId,
          virtualClockSeq: outcome.seq,
          originClientId,
        });
      }
      res.status(outcome.accepted ? 200 : 422).json(outcome);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to ingest into ATLAS.' });
    }
  });

  app.post('/api/atlas/:workspaceId/propose', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as {
        evidence?: EvidenceEntry;
        proposal?: MutationProposal;
      };
      if (!body?.evidence || !body?.proposal) {
        res.status(400).json({ error: 'evidence and proposal payloads are required.' });
        return;
      }
      if (body.evidence.workspaceId !== workspaceId || body.proposal.workspaceId !== workspaceId) {
        res.status(400).json({ error: 'Payload workspaceId must match route workspaceId.' });
        return;
      }
      const outcome = await atlas.evaluateAndCommitProposal({
        evidence: body.evidence,
        proposal: body.proposal,
      });
      res.status(outcome.accepted ? 200 : 422).json(outcome);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to evaluate proposal.' });
    }
  });

  app.get('/api/atlas/:workspaceId/ontology', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const meta = await atlas.ensureWorkspaceInitialized(workspaceId);
      const versions = await atlas.listOntologyVersions(workspaceId);
      res.json({ activeVersion: meta.ontologyVersion, schemaVersion: meta.schemaVersion, versions });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load ontology registry.' });
    }
  });

  app.post('/api/atlas/:workspaceId/ontology', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as { spec?: OntologyVersionSpec; activate?: boolean };
      if (!body?.spec?.version?.trim() || !Array.isArray(body.spec.entityTypes) || !Array.isArray(body.spec.relationTypes)) {
        res.status(400).json({ error: 'Valid OntologyVersionSpec (version, entityTypes, relationTypes) is required.' });
        return;
      }
      const saved = await atlas.registerOntologyVersion(
        workspaceId,
        {
          ...body.spec,
          semver: body.spec.semver || body.spec.version.replace(/^v/, ''),
          createdAt: body.spec.createdAt || new Date().toISOString(),
        },
        body.activate !== false
      );
      res.status(201).json({ ontology: saved });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register ontology version.' });
    }
  });

  app.post('/api/atlas/:workspaceId/perspectives', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as {
        perspectiveId?: string;
        label?: string;
        kind?: PerspectiveRecord['kind'];
      };
      if (!body?.perspectiveId?.trim()) {
        res.status(400).json({ error: 'perspectiveId is required.' });
        return;
      }
      const kind: PerspectiveRecord['kind'] =
        body.kind === 'analyst' || body.kind === 'system' || body.kind === 'thread_actor'
          ? body.kind
          : 'speaker';
      const perspective = await atlas.ensurePerspective(
        workspaceId,
        body.perspectiveId.trim(),
        body.label?.trim() || body.perspectiveId.trim(),
        kind
      );
      res.status(201).json({ perspective });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create perspective.' });
    }
  });

  app.post('/api/atlas/:workspaceId/conflicts/:conflictId/resolve', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const conflictId = req.params.conflictId.trim();
      const body = req.body as {
        resolution?: 'supersede_a' | 'supersede_b' | 'coexist_perspectives' | 'dismiss';
        note?: string;
      };
      const allowed = new Set(['supersede_a', 'supersede_b', 'coexist_perspectives', 'dismiss']);
      if (!body?.resolution || !allowed.has(body.resolution)) {
        res.status(400).json({ error: 'resolution must be supersede_a, supersede_b, coexist_perspectives, or dismiss.' });
        return;
      }
      const resolved = await atlas.resolveConflict({
        workspaceId,
        conflictId,
        resolution: body.resolution,
        note: body.note?.trim() || undefined,
      });
      res.json({ conflict: resolved });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve conflict.' });
    }
  });

  app.get('/api/atlas/:workspaceId/traverse/:entityId', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const entityId = req.params.entityId.trim();
      const asOfSeq = parseOptionalSeq(req.query.asOfSeq);
      const perspectiveId =
        typeof req.query.perspectiveId === 'string' && req.query.perspectiveId.trim()
          ? req.query.perspectiveId.trim()
          : 'global';
      const result = await atlas.traverseEntityNeighbors({
        workspaceId,
        entityId,
        perspectiveId,
        asOfSeq,
      });
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Traversal failed.' });
    }
  });

  app.post('/api/atlas/:workspaceId/compile-context', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as { query?: string; perspectiveId?: string; asOfSeq?: number };
      const asOfSeq = parseOptionalSeq(body?.asOfSeq);
      const compiled = await atlas.compileAgentContext({
        workspaceId,
        query: body?.query?.trim() || '',
        perspectiveId: body?.perspectiveId?.trim() || 'global',
        asOfSeq,
      });
      res.json(compiled);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to compile ATLAS context.' });
    }
  });

  app.post('/api/atlas/:workspaceId/agent-query', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as {
        query?: string;
        perspectiveId?: string;
        asOfSeq?: number;
        useGemini?: boolean;
      };
      const query = body?.query?.trim();
      if (!query) {
        res.status(400).json({ error: 'query is required.' });
        return;
      }
      const asOfSeq = parseOptionalSeq(body?.asOfSeq);
      const perspectiveId = body?.perspectiveId?.trim() || 'global';
      // Compile strictly <= asOfSeq before any synthesis -> zero future leakage!
      const compiled = await atlas.compileAgentContext({
        workspaceId,
        query,
        perspectiveId,
        asOfSeq,
      });

      const buildDeterministicAnswer = (reasonNote?: string) => {
        const deterministicLines = [
          `Grounded Answer (Deterministic SurrealDB Compiler, Clock #${compiled.asOfSeq} of #${compiled.virtualClockSeq}, Perspective: ${compiled.perspectiveId})${reasonNote ? ` — ${reasonNote}` : ''}:`,
          '',
          compiled.activePropositions.length === 0
            ? 'No active claims matched this query up to the selected virtual clock.'
            : `Matched ${compiled.activePropositions.length} active claim(s) across ${compiled.matchedEntities.length} entity/entities:`,
          ...compiled.activePropositions
            .slice(0, 8)
            .map(
              (p) =>
                `- [${p.status}, unc=${Math.round(p.uncertainty * 100)}%, cite #${p.evidenceSeq}] (${p.perspectiveId}) ${p.claimText}`
            ),
        ];
        if (compiled.historicalRevisions.length > 0) {
          deterministicLines.push(
            '',
            `Superseded History (${compiled.historicalRevisions.length}):`,
            ...compiled.historicalRevisions
              .slice(0, 5)
              .map(
                (h) =>
                  `- [superseded v${h.interpretationVersion}, cite #${h.evidenceSeq}] ${h.claimText}`
              )
          );
        }
        if (compiled.openConflicts.length > 0) {
          deterministicLines.push(
            '',
            `Open Conflicts (${compiled.openConflicts.length}): ${compiled.openConflicts
              .map((c) => `${c.conflictId} [${c.reason}]`)
              .join('; ')}`
          );
        }
        return deterministicLines.join('\n');
      };

      const ai = body.useGemini === false ? null : geminiClientFactory();
      if (!ai) {
        res.json({
          mode: 'deterministic-compiler',
          answer: buildDeterministicAnswer(),
          compiled,
        });
        return;
      }

      const runGrounded = async (modelId: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite') => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        let raceTimerId: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            ai.models.generateContent({
              model: modelId,
              contents: query,
              config: {
                abortSignal: controller.signal,
                systemInstruction: `You are an ATLAS Relationship Intelligence query engine.
Answer strictly and exclusively from the compiled temporal snapshot below (virtual clock <= #${compiled.asOfSeq}, perspective=${compiled.perspectiveId}).
Never invent facts outside this snapshot, always cite evidence sequence numbers (#seq), and explicitly surface uncertainty or open conflicts when present.

${compiled.contextBriefMarkdown}`,
                ...(modelId === 'gemini-4-hydrogen'
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
              },
            }),
            new Promise<never>((_, reject) => {
              raceTimerId = setTimeout(
                () => reject(new Error(`Gemini ${modelId} request timeout`)),
                5500
              );
            }),
          ]);
        } finally {
          clearTimeout(timeoutId);
          if (raceTimerId) clearTimeout(raceTimerId);
        }
      };

      const isTransientGemini = (err: unknown) => {
        const info = normalizeGeminiApiError(err);
        const raw = err instanceof Error ? err.message : '';
        return info.isQuota || /503|UNAVAILABLE|high demand|overloaded|timeout|abort/i.test(raw);
      };

      try {
        const r = await runGrounded('gemini-4-hydrogen');
        res.json({
          mode: 'gemini-4-hydrogen',
          answer: r.text?.trim() || compiled.contextBriefMarkdown,
          compiled,
        });
      } catch (err) {
        if (isTransientGemini(err)) {
          try {
            const fallback = await runGrounded('gemini-3.1-flash-lite');
            res.json({
              mode: 'gemini-3.1-flash-lite',
              answer: fallback.text?.trim() || compiled.contextBriefMarkdown,
              compiled,
            });
            return;
          } catch {
            res.json({
              mode: 'deterministic-compiler (Gemini fallback)',
              answer: buildDeterministicAnswer('Gemini temporarily unavailable'),
              compiled,
            });
            return;
          }
        }
        res.json({
          mode: 'deterministic-compiler (Gemini fallback)',
          answer: buildDeterministicAnswer('deterministic fallback'),
          compiled,
        });
      }
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'ATLAS agent query failed.' });
    }
  });

  app.post('/api/atlas/:workspaceId/replay', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const body = req.body as { targetSeq?: number; replayWorkspaceId?: string };
      const targetSeq = parseOptionalSeq(body?.targetSeq);
      const replayWs =
        body?.replayWorkspaceId?.trim() ||
        `${workspaceId}__replay_s${targetSeq ?? 'latest'}_${Date.now()}`;
      const state = await atlas.getStateAsOf(workspaceId, undefined, '__all__');
      const snapshot = await atlas.replayUpToClock(
        workspaceId,
        targetSeq ?? state.virtualClockSeq,
        replayWs
      );
      res.json({ replayWorkspaceId: replayWs, snapshot });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Replay failed.' });
    }
  });

  app.post('/api/atlas/:workspaceId/recover', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const report = await atlas.recoverFromFailure(workspaceId);
      res.json(report);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Recovery check failed.' });
    }
  });

  app.post('/api/atlas/:workspaceId/verify-immutability', async (req, res) => {
    const atlas = requireAtlas(req, res);
    if (!atlas) return;
    try {
      const workspaceId = sanitizeWorkspaceParam(req.params.workspaceId);
      const report = await atlas.verifyLedgerImmutability(workspaceId);
      res.json(report);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Immutability probe failed.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}
