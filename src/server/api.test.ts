import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import type { GoogleGenAI } from '@google/genai';
import { createApiApp } from './createApp';
import { RelateManager } from './relateService';
import { SyncHub } from './syncHub';
import { WorkspaceStore } from './workspaceStore';
import { AtlasBackend } from '../atlas/atlasStore';
import { applyExtractionDelta, createEmptyPipelineState } from '../pipeline/ontologyEngine';
import { runLocalExtraction } from '../pipeline/localExtractor';
import type { ThreadDataset } from '../pipeline/types';

async function startTestServer(geminiClientFactory?: () => GoogleGenAI | null) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontothread-api-'));
  const relateDir = path.join(tmpDir, 'relate');
  const workspaceDir = path.join(tmpDir, 'workspaces');

  const relateManager = new RelateManager(relateDir);
  const workspaceStore = new WorkspaceStore(workspaceDir);
  const atlasBackend = await AtlasBackend.create({ endpoint: 'mem://' });

  let syncHub: SyncHub | null = null;
  const app = createApiApp({
    relateManager,
    workspaceStore,
    atlasBackend,
    geminiClientFactory: geminiClientFactory ?? (() => null),
    spritesTokenReader: () => ({ token: null, envVar: null }),
    onWorkspaceEvent: (evt) => syncHub?.broadcast(evt),
  });

  const server = http.createServer(app);
  syncHub = new SyncHub(server, () => workspaceStore.getSnapshot());

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws/sync`;

  return {
    baseUrl,
    wsUrl,
    cleanup: async () => {
      syncHub?.close();
      relateManager.checkpointAll();
      await atlasBackend.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('HTTP API end-to-end: health, clean empty workspaces, ingestion, Relate auto-sync, WS sync & Cypher', async () => {
  const ctx = await startTestServer();
  const wsEvents: Array<{ type: string; threadId?: string; revision?: number }> = [];
  const ws = new WebSocket(ctx.wsUrl);
  ws.on('message', (raw) => {
    wsEvents.push(JSON.parse(raw.toString()) as { type: string; threadId?: string; revision?: number });
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(wsEvents.some((e) => e.type === 'workspace:init'));

  try {
    // 1. Health & Security Headers
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      relate: { ready: boolean; databaseCount: number };
    };
    assert.equal(health.ok, true);
    assert.equal(health.status, 'healthy');
    assert.equal(health.relate.ready, true);
    assert.ok(health.relate.databaseCount >= 1);

    // Initial workspace snapshot has zero fake threads
    const initWsRes = await fetch(`${ctx.baseUrl}/api/workspaces`);
    const initWs = (await initWsRes.json()) as { threads: Record<string, unknown> };
    assert.deepEqual(initWs.threads, {});

    // 2. Unknown API path returns 404 JSON + malformed JSON returns 400 JSON
    const notFoundRes = await fetch(`${ctx.baseUrl}/api/nonexistent`);
    assert.equal(notFoundRes.status, 404);
    const badJsonRes = await fetch(`${ctx.baseUrl}/api/ingest/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"bad":',
    });
    assert.equal(badJsonRes.status, 400);

    // 3. Ingestion endpoint validation + deterministic extraction
    const invalidIngest = await fetch(`${ctx.baseUrl}/api/ingest/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { id: 'x', index: 0, sender: '', timestamp: '09:00', text: '' } }),
    });
    assert.equal(invalidIngest.status, 400);

    const thread: ThreadDataset = {
      id: 'custom-api-thread',
      title: 'API Persisted Thread',
      domain: 'General',
      description: 'Integration test thread.',
      messages: [
        {
          id: 'm1',
          index: 0,
          sender: 'Alex Kim',
          timestamp: '09:00',
          text: 'Checkout-API reported latency spike in EU-West against Redis-Cache-01.',
        },
        {
          id: 'm2',
          index: 1,
          sender: 'Jordan Lee',
          timestamp: '09:05',
          text: 'Release v2.1.0 rolled out to Checkout-API.',
        },
        {
          id: 'm3',
          index: 2,
          sender: 'Sam Patel',
          timestamp: '09:10',
          text: 'Assigned Ticket-101 to Jordan Lee.',
        },
      ],
    };

    const ingestRes = await fetch(`${ctx.baseUrl}/api/ingest/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: thread.messages[0], engine: 'local' }),
    });
    assert.equal(ingestRes.status, 200);
    const ingestJson = (await ingestRes.json()) as { delta: { entities: unknown[]; relations: unknown[] } };
    assert.ok(ingestJson.delta.entities.length >= 3);

    // 4. Workspace save -> automatically syncs default Relate DB + broadcasts WS workspace:updated
    let state = createEmptyPipelineState();
    for (let i = 0; i < 3; i++) {
      const d = runLocalExtraction(thread.messages[i], state);
      state = applyExtractionDelta(state, d, thread.messages[i]);
    }
    const saveRes = await fetch(`${ctx.baseUrl}/api/workspaces/custom-api-thread`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        thread,
        state,
        activeThreadId: 'custom-api-thread',
        engine: 'local',
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = (await saveRes.json()) as {
      revision: number;
      relateSync: { nodesCreated: number; relationshipsCreated: number } | null;
    };
    assert.equal(saveJson.revision, 1);
    assert.ok(saveJson.relateSync && saveJson.relateSync.nodesCreated >= Object.keys(state.nodes).length);

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      wsEvents.some((e) => e.type === 'workspace:updated' && e.threadId === 'custom-api-thread' && e.revision === 1)
    );

    // Verify default ontothread DB already has synced nodes without manual sync
    const introspectDefault = await fetch(`${ctx.baseUrl}/api/relate/introspect?database=ontothread`);
    assert.equal(introspectDefault.status, 200);
    const introspectJson = (await introspectDefault.json()) as { nodeCount: number; relationshipCount: number };
    assert.ok(introspectJson.nodeCount >= Object.keys(state.nodes).length);
    assert.ok(introspectJson.relationshipCount >= Object.keys(state.edges).length);

    const wsGet = await fetch(`${ctx.baseUrl}/api/workspaces`);
    const wsJson = (await wsGet.json()) as {
      activeThreadId: string;
      pipelineStates: Record<string, { processedCount: number }>;
    };
    assert.equal(wsJson.activeThreadId, 'custom-api-thread');
    assert.equal(wsJson.pipelineStates['custom-api-thread']?.processedCount, 3);

    // 5. Relate DB create, sync, Cypher query, introspect, delete
    const createDbRes = await fetch(`${ctx.baseUrl}/api/relate/databases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'api-test-db' }),
    });
    assert.equal(createDbRes.status, 201);

    const syncRes = await fetch(`${ctx.baseUrl}/api/relate/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        database: 'api-test-db',
        state,
        threadTitle: thread.title,
        replaceExisting: true,
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { nodesCreated: number; relationshipsCreated: number };
    assert.ok(syncJson.nodesCreated >= Object.keys(state.nodes).length);
    assert.ok(syncJson.relationshipsCreated >= Object.keys(state.edges).length);

    const queryRes = await fetch(`${ctx.baseUrl}/api/relate/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        database: 'api-test-db',
        cypher: 'MATCH (a:Entity)-[r]->(b:Entity) RETURN a.label AS src, type(r) AS pred, b.label AS tgt',
      }),
    });
    assert.equal(queryRes.status, 200);
    const queryJson = (await queryRes.json()) as { rows: unknown[] };
    assert.ok(queryJson.rows.length >= 3);

    const badCypherRes = await fetch(`${ctx.baseUrl}/api/relate/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ database: 'api-test-db', cypher: 'MATCH (broken' }),
    });
    assert.equal(badCypherRes.status, 400);

    const delDbRes = await fetch(`${ctx.baseUrl}/api/relate/databases/api-test-db`, {
      method: 'DELETE',
    });
    assert.equal(delDbRes.status, 200);
  } finally {
    ws.close();
    await ctx.cleanup();
  }
});

test('POST /api/chat validates input, enforces free-tier models, and uses graph systemInstruction', async () => {
  interface CapturedOpts {
    model?: string;
    history?: Array<{ role: string; parts: Array<{ text: string }> }>;
    config?: { systemInstruction?: string };
  }
  const captured: { opts: CapturedOpts | null; sentMessage: string | null } = {
    opts: null,
    sentMessage: null,
  };

  const fakeGemini = {
    chats: {
      create(opts: CapturedOpts) {
        captured.opts = opts;
        return {
          async sendMessage(arg: { message: string }) {
            captured.sentMessage = arg.message;
            return { text: 'Checkout-API is impacted by Redis-Cache-01.' };
          },
        };
      },
    },
  } as unknown as GoogleGenAI;

  const ctx = await startTestServer(() => fakeGemini);
  try {
    // Reject missing user turn
    const emptyChat = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(emptyChat.status, 400);

    // Multi-turn request with non-free model requested -> clamped to gemini-4-hydrogen
    const chatRes = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-4-carbon',
        persona: 'analyst',
        messages: [
          { role: 'model', text: 'Leading model greeting should be trimmed from history' },
          { role: 'user', text: 'What services are connected?' },
          { role: 'model', text: 'Checkout-API connects to Redis-Cache-01.' },
          { role: 'user', text: 'Explain the latency issue.' },
        ],
        threadContext: {
          threadTitle: 'Latency Audit',
          totalMessages: 2,
          processedCount: 2,
          classes: [{ name: 'Service', parentClass: 'System', instanceCount: 2 }],
          predicates: [{ name: 'depends_on', usageCount: 1 }],
          nodes: [{ label: 'Checkout-API', className: 'Service', mentionCount: 2 }],
          edges: [{ source: 'Checkout-API', predicate: 'depends_on', target: 'Redis-Cache-01' }],
        },
      }),
    });

    assert.equal(chatRes.status, 200);
    const chatJson = (await chatRes.json()) as { reply: string; model: string };
    assert.equal(chatJson.model, 'gemini-4-hydrogen');
    assert.match(chatJson.reply, /Checkout-API/);
    assert.equal(captured.opts?.model, 'gemini-4-hydrogen');
    assert.equal(captured.opts?.history?.length, 2);
    assert.equal(captured.opts?.history?.[0]?.role, 'user');
    assert.match(captured.opts?.config?.systemInstruction ?? '', /Latency Audit/);
    assert.equal(captured.sentMessage, 'Explain the latency issue.');

    // Free alternative model works cleanly
    const liteRes = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-3.1-flash-lite',
        messages: [{ role: 'user', text: 'Summarize briefly.' }],
      }),
    });
    assert.equal(liteRes.status, 200);
    const liteJson = (await liteRes.json()) as { model: string };
    assert.equal(liteJson.model, 'gemini-3.1-flash-lite');
  } finally {
    await ctx.cleanup();
  }
});

test('POST /api/chat automatically falls back to gemini-3.1-flash-lite when gemini-4-hydrogen hits 429 quota', async () => {
  const modelsTried: string[] = [];
  const fakeGemini = {
    chats: {
      create(opts: { model?: string }) {
        const m = opts.model ?? '';
        modelsTried.push(m);
        return {
          async sendMessage() {
            if (m === 'gemini-4-hydrogen') {
              throw new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}');
            }
            return { text: 'Fallback free-tier answer based on your graph.' };
          },
        };
      },
    },
  } as unknown as GoogleGenAI;

  const ctx = await startTestServer(() => fakeGemini);
  try {
    const res = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-4-hydrogen',
        messages: [{ role: 'user', text: 'Who is involved?' }],
      }),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { reply: string; model: string };
    assert.equal(json.model, 'gemini-3.1-flash-lite');
    assert.match(json.reply, /Fallback free-tier answer/);
    assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  } finally {
    await ctx.cleanup();
  }
});

test('POST /api/chat merges consecutive user turns and POST /api/ingest/step handles missing key + 429 fallback', async () => {
  // Missing Gemini key returns clean 400 on /api/ingest/step with engine=gemini
  const noKeyCtx = await startTestServer(() => null);
  try {
    const missingKeyRes = await fetch(`${noKeyCtx.baseUrl}/api/ingest/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: 'gemini',
        message: {
          id: 'm-1',
          index: 0,
          sender: 'Alex',
          timestamp: '09:00',
          text: 'Checkout-API failed.',
        },
      }),
    });
    assert.equal(missingKeyRes.status, 400);
    const missingJson = (await missingKeyRes.json()) as { error: string };
    assert.match(missingJson.error, /GEMINI_API_KEY/i);
  } finally {
    await noKeyCtx.cleanup();
  }

  // Gemini 429 fallback on /api/ingest/step + alternating-role merge on /api/chat
  const ingestModels: string[] = [];
  let chatHistorySeen: Array<{ role: string; parts: Array<{ text: string }> }> | undefined;
  let chatSentMsg = '';

  const fakeGemini = {
    models: {
      async generateContent(opts: { model: string }) {
        ingestModels.push(opts.model);
        if (opts.model === 'gemini-4-hydrogen') {
          throw new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}');
        }
        return {
          text: JSON.stringify({
            summary: 'Extracted Checkout-API via fallback.',
            entities: [{ canonicalName: 'Checkout-API', className: 'Service', aliases: [], properties: [] }],
            relations: [],
          }),
        };
      },
    },
    chats: {
      create(opts: { history?: Array<{ role: string; parts: Array<{ text: string }> }> }) {
        chatHistorySeen = opts.history;
        return {
          async sendMessage(arg: { message: string }) {
            chatSentMsg = arg.message;
            return { text: 'Merged consecutive user turns cleanly.' };
          },
        };
      },
    },
  } as unknown as GoogleGenAI;

  const ctx = await startTestServer(() => fakeGemini);
  try {
    const stepRes = await fetch(`${ctx.baseUrl}/api/ingest/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: 'gemini',
        message: {
          id: 'm-1',
          index: 0,
          sender: 'Alex',
          timestamp: '09:00',
          text: 'Checkout-API failed.',
        },
      }),
    });
    assert.equal(stepRes.status, 200);
    const stepJson = (await stepRes.json()) as { notice?: string; delta: { summary: string } };
    assert.match(stepJson.notice ?? '', /Gemini 3.1 Flash Lite/);
    assert.deepEqual(ingestModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

    // Two consecutive user turns after a failed attempt must merge cleanly before sendMessage
    const retryChatRes = await fetch(`${ctx.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'user', text: 'First unanswered question' },
          { role: 'user', text: 'Retry question' },
        ],
      }),
    });
    assert.equal(retryChatRes.status, 200);
    assert.equal(chatHistorySeen?.length ?? 0, 0);
    assert.equal(chatSentMsg, 'First unanswered question\n\nRetry question');
  } finally {
    await ctx.cleanup();
  }
});

test('ATLAS HTTP API end-to-end: virtual clock ingestion, asOfSeq isolation, conflicts, replay, immutability, and grounded agent-query', async () => {
  const ctx = await startTestServer();
  const ws = 'atlas-http-e2e';

  try {
    const r1 = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: 'h1',
        sender: 'Alex Kim',
        timestampLabel: '09:00',
        rawText: 'Postmortem-99 is assigned to Alex Kim.',
      }),
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as { accepted: boolean; seq: number };
    assert.equal(j1.accepted, true);
    assert.equal(j1.seq, 1);

    const r2 = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: 'h2',
        sender: 'Taylor Chen',
        timestampLabel: '09:05',
        rawText: 'Postmortem-99 is assigned to Jordan Lee.',
      }),
    });
    assert.equal(r2.status, 200);
    const j2 = (await r2.json()) as {
      conflictsCreated: Array<{ conflictId: string }>;
    };
    assert.equal(j2.conflictsCreated.length, 1);

    // Check historical state strictly at seq=1 (Jordan Lee must NOT leak!)
    const histRes = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/state?asOfSeq=1&perspectiveId=global`);
    assert.equal(histRes.status, 200);
    const histJson = (await histRes.json()) as {
      snapshot: {
        asOfSeq: number;
        virtualClockSeq: number;
        entities: Array<{ canonicalName: string }>;
        conflicts: unknown[];
      };
    };
    assert.equal(histJson.snapshot.asOfSeq, 1);
    assert.equal(histJson.snapshot.virtualClockSeq, 2);
    assert.equal(histJson.snapshot.conflicts.length, 0);
    assert.ok(!histJson.snapshot.entities.some((e) => e.canonicalName === 'Jordan Lee'));

    // Deterministic grounded agent query at seq=1 must NOT leak seq=2
    const aqRes = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/agent-query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'Postmortem-99 Jordan Lee', asOfSeq: 1, useGemini: false }),
    });
    assert.equal(aqRes.status, 200);
    const aqJson = (await aqRes.json()) as { answer: string };
    assert.ok(!aqJson.answer.includes('Jordan Lee'));

    // Resolve conflict at latest clock
    const resConf = await fetch(
      `${ctx.baseUrl}/api/atlas/${ws}/conflicts/${encodeURIComponent(j2.conflictsCreated[0].conflictId)}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution: 'supersede_a', note: 'Jordan verified.' }),
      }
    );
    assert.equal(resConf.status, 200);

    // Verify ledger immutability guard & failure recovery over HTTP
    const immRes = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/verify-immutability`, {
      method: 'POST',
    });
    assert.equal(immRes.status, 200);
    const immJson = (await immRes.json()) as { guardEnforced: boolean; evidenceCount: number };
    assert.equal(immJson.guardEnforced, true);
    assert.equal(immJson.evidenceCount, 2);

    const recRes = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/recover`, { method: 'POST' });
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as { consistent: boolean; virtualClockSeq: number };
    assert.equal(recJson.consistent, true);
    assert.equal(recJson.virtualClockSeq, 2);

    const repRes = await fetch(`${ctx.baseUrl}/api/atlas/${ws}/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetSeq: 1 }),
    });
    assert.equal(repRes.status, 200);
    const repJson = (await repRes.json()) as { snapshot: { evidence: unknown[] } };
    assert.equal(repJson.snapshot.evidence.length, 1);
  } finally {
    await ctx.cleanup();
  }
});
