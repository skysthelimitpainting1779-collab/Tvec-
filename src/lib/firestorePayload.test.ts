import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFirestoreThreadDocPayload,
  FIRESTORE_SAFE_BYTE_BUDGET,
  sanitizeFirestoreId,
  stripUndefinedDeep,
} from './firestorePayload';
import type { PipelineState, ThreadDataset } from '../pipeline/types';

test('stripUndefinedDeep removes nested undefined properties and non-finite numbers', () => {
  const dirty = {
    a: 1,
    b: undefined,
    c: NaN,
    nested: {
      ok: 'yes',
      inverseName: undefined,
      arr: [1, undefined, { x: undefined, y: 'keep' }],
    },
  };

  const clean = stripUndefinedDeep(dirty);
  assert.equal('b' in clean, false);
  assert.equal(clean.c, 0);
  assert.equal('inverseName' in clean.nested, false);
  assert.deepEqual(clean.nested.arr, [1, { y: 'keep' }]);
  assert.equal(sanitizeFirestoreId('csv.123/abc def'), 'csv-123-abc-def');
});

test('buildFirestoreThreadDocPayload compacts oversized CSV threads and graphs under 1 MiB limit', () => {
  const bigMessages = Array.from({ length: 1200 }, (_, i) => ({
    id: `m-${i}`,
    index: i,
    sender: `Sender_${i % 20}`,
    timestamp: '09:00',
    text: `Message #${i}: ${'verbose diagnostic context '.repeat(40)}`,
  }));

  const nodes: PipelineState['nodes'] = {};
  const edges: PipelineState['edges'] = {};
  for (let i = 0; i < 900; i++) {
    nodes[`node_${i}`] = {
      id: `node_${i}`,
      label: `Entity_${i}`,
      className: 'System',
      aliases: [`Alias_${i}`],
      properties: { summary: 'property payload '.repeat(12) },
      firstSeenStep: i,
      lastSeenStep: i,
      mentionCount: 1000 - i,
      provenanceSteps: [i],
    };
  }
  for (let i = 0; i < 1400; i++) {
    const s = `node_${i % 900}`;
    const t = `node_${(i + 1) % 900}`;
    edges[`edge_${i}`] = {
      id: `edge_${i}`,
      sourceId: s,
      targetId: t,
      predicate: 'depends_on',
      confidence: 0.9,
      evidenceSnippets: ['evidence snippet '.repeat(25)],
      firstSeenStep: i,
      lastSeenStep: i,
      provenanceSteps: [i],
      weight: 1,
    };
  }

  const thread: ThreadDataset = {
    id: 'csv-massive-0',
    title: 'Huge CSV Export',
    domain: 'Operations',
    description: 'Large thread stress test',
    messages: bigMessages,
  };

  const state: PipelineState = {
    nodes,
    edges,
    classes: {
      System: {
        name: 'System',
        parentClass: 'Thing',
        description: 'System entity',
        attributes: ['summary'],
        colorHex: '#2563eb',
        firstSeenStep: 0,
        instanceCount: 900,
      },
    },
    predicates: {
      depends_on: {
        name: 'depends_on',
        domainClasses: ['System'],
        rangeClasses: ['System'],
        description: 'Depends on',
        usageCount: 1400,
        firstSeenStep: 0,
      },
    },
    deltas: [],
    processedCount: 1200,
    highlights: null,
  };

  const payload = buildFirestoreThreadDocPayload({
    ownerId: 'user-123',
    threadId: 'csv-massive-0',
    thread,
    state,
    revision: 1,
    engine: 'local',
  });

  const encodedBytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  assert.ok(encodedBytes < 950_000, `Expected payload < 950KB, got ${encodedBytes}`);
  assert.ok(payload.messages.length <= 100);
  assert.ok(Object.keys(payload.pipelineState.nodes).length <= 600);
  assert.ok(FIRESTORE_SAFE_BYTE_BUDGET < 1_000_000);
});
