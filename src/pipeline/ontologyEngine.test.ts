import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExtractionBatch,
  applyExtractionDelta,
  canonicalizeKey,
  createEmptyPipelineState,
  exportOntologyJsonLd,
  exportOntologyTurtle,
  mergeNodesInState,
  reclassifyNodeInState,
  replayPipelineUpTo,
} from './ontologyEngine';
import { runLocalExtraction } from './localExtractor';
import type { ExtractionDelta, ThreadMessage } from './types';

const msg0: ThreadMessage = {
  id: 'm0',
  index: 0,
  sender: 'Priya Nair',
  role: 'SRE',
  timestamp: '09:12',
  text: 'Checkout-API latency spiked in EU-West.',
};

const msg1: ThreadMessage = {
  id: 'm1',
  index: 1,
  sender: 'Marcus Vance',
  timestamp: '09:14',
  text: 'Priya confirmed v2.14.0 deployed to Checkout API.',
};

test('applyExtractionDelta resolves aliases, builds ontology classes & predicates, and tracks step highlights', () => {
  const s0 = createEmptyPipelineState();
  const delta0: ExtractionDelta = {
    messageId: 'm0',
    stepIndex: 0,
    engine: 'local',
    summary: 'Step 0',
    entities: [
      { canonicalName: 'Checkout-API', className: 'Service', parentClass: 'System', aliases: [], properties: { latency: '4200ms' } },
      { canonicalName: 'EU-West', className: 'Region', parentClass: 'Place', aliases: [], properties: {} },
    ],
    relations: [
      {
        sourceName: 'Checkout-API',
        targetName: 'EU-West',
        predicate: 'deployed_in',
        confidence: 0.9,
        evidence: 'Checkout-API latency spiked in EU-West.',
      },
    ],
  };

  const s1 = applyExtractionDelta(s0, delta0, msg0);
  assert.equal(s1.processedCount, 1);
  assert.ok(s1.nodes['node_checkout_api']);
  assert.ok(s1.nodes['node_priya_nair']);
  assert.equal(s1.classes['Service']?.parentClass, 'System');
  assert.equal(s1.classes['Service']?.instanceCount, 1);
  assert.deepEqual(s1.predicates['deployed_in']?.domainClasses, ['Service']);
  assert.deepEqual(s1.predicates['deployed_in']?.rangeClasses, ['Region']);
  assert.equal('inverseName' in s1.predicates['deployed_in']!, false);

  // Step 1 uses alias "Checkout API" and first name "Priya" -> must merge onto existing nodes!
  const delta1: ExtractionDelta = {
    messageId: 'm1',
    stepIndex: 1,
    engine: 'local',
    summary: 'Step 1',
    entities: [
      { canonicalName: 'Priya', className: 'Person', aliases: [], properties: {} },
      { canonicalName: 'Checkout API', className: 'Service', aliases: [], properties: { version: 'v2.14.0' } },
      { canonicalName: 'v2.14.0', className: 'Release', parentClass: 'Artifact', aliases: [], properties: {} },
    ],
    relations: [
      {
        sourceName: 'v2.14.0',
        targetName: 'Checkout API',
        predicate: 'deployed_to',
        confidence: 0.95,
        evidence: 'v2.14.0 deployed to Checkout API.',
      },
    ],
  };

  const s2 = applyExtractionDelta(s1, delta1, msg1);
  assert.equal(s2.processedCount, 2);
  assert.equal(s2.nodes['node_checkout_api'].mentionCount, 2);
  assert.ok(s2.nodes['node_checkout_api'].aliases.includes('Checkout API'));
  assert.equal(s2.nodes['node_checkout_api'].properties.version, 'v2.14.0');
  assert.equal(s2.nodes['node_priya_nair'].mentionCount, 2);
  assert.ok(s2.highlights?.addedNodeIds.includes('node_v2_14_0'));
  assert.ok(s2.highlights?.updatedNodeIds.includes('node_checkout_api'));

  // Replay up to step 1 reconstructs exact state s1
  const replayed = replayPipelineUpTo([msg0, msg1], [delta0, delta1], 1);
  assert.equal(Object.keys(replayed.nodes).length, Object.keys(s1.nodes).length);
  assert.equal(replayed.processedCount, 1);
});

test('mergeNodesInState and reclassifyNodeInState maintain graph & ontology integrity', () => {
  let state = createEmptyPipelineState();
  state = applyExtractionDelta(
    state,
    {
      messageId: 'm0',
      stepIndex: 0,
      engine: 'local',
      summary: 'Init',
      entities: [
        { canonicalName: 'Redis-Cache-01', className: 'Database', aliases: [], properties: {} },
        { canonicalName: 'Primary Redis', className: 'Entity', aliases: [], properties: {} },
        { canonicalName: 'Order Service', className: 'Service', aliases: [], properties: {} },
      ],
      relations: [
        { sourceName: 'Order Service', targetName: 'Primary Redis', predicate: 'depends_on', confidence: 0.8, evidence: 'test' },
      ],
    },
    msg0
  );

  const merged = mergeNodesInState(state, 'node_primary_redis', 'node_redis_cache_01');
  assert.equal(merged.nodes['node_primary_redis'], undefined);
  assert.ok(merged.nodes['node_redis_cache_01'].aliases.includes('Primary Redis'));
  assert.ok(Object.values(merged.edges).some((e) => e.targetId === 'node_redis_cache_01'));

  const reclassified = reclassifyNodeInState(merged, 'node_redis_cache_01', 'Infrastructure');
  assert.equal(reclassified.nodes['node_redis_cache_01'].className, 'Infrastructure');
  assert.deepEqual(reclassified.predicates['depends_on'].rangeClasses, ['Infrastructure']);

  const ttl = exportOntologyTurtle(reclassified);
  assert.match(ttl, /ot:Infrastructure a owl:Class/);
  assert.match(ttl, /ot:depends_on a owl:ObjectProperty/);

  const jsonld = JSON.parse(exportOntologyJsonLd(reclassified));
  assert.ok(Array.isArray(jsonld['@graph']));
});

test('applyExtractionBatch matches sequential delta application and caps deltas on large CSV batches', () => {
  const sampleMsgs: ThreadMessage[] = [
    msg0,
    msg1,
    {
      id: 'm2',
      index: 2,
      sender: 'Priya Nair',
      timestamp: '09:20',
      text: 'Redis-Cache-01 connected cleanly after v2.14.0 rollout.',
    },
  ];

  let sequential = createEmptyPipelineState();
  for (const m of sampleMsgs) {
    sequential = applyExtractionDelta(sequential, runLocalExtraction(m, sequential), m);
  }

  const batched = applyExtractionBatch(createEmptyPipelineState(), sampleMsgs, runLocalExtraction);
  assert.equal(batched.processedCount, sequential.processedCount);
  assert.deepEqual(Object.keys(batched.nodes).sort(), Object.keys(sequential.nodes).sort());
  assert.deepEqual(Object.keys(batched.edges).sort(), Object.keys(sequential.edges).sort());

  // Large batch caps stored deltas at maxStoredDeltas
  const hugeMsgs: ThreadMessage[] = Array.from({ length: 320 }, (_, i) => ({
    id: `bulk-${i}`,
    index: i,
    sender: `User-${i % 15}`,
    timestamp: '10:00',
    text: `Service-${i % 25} reported latency in EU-West.`,
  }));
  const hugeBatch = applyExtractionBatch(createEmptyPipelineState(), hugeMsgs, runLocalExtraction, 250);
  assert.equal(hugeBatch.processedCount, 320);
  assert.equal(hugeBatch.deltas.length, 250);
  assert.equal(hugeBatch.deltas[0].stepIndex, 70);
});

test('canonicalizeKey assigns distinct deterministic keys for non-ASCII names', () => {
  const tokyoKey = canonicalizeKey('東京');
  const osakaKey = canonicalizeKey('大阪');
  assert.ok(tokyoKey.startsWith('u_'));
  assert.ok(osakaKey.startsWith('u_'));
  assert.notEqual(tokyoKey, osakaKey);
});
