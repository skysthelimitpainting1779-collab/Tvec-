import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEmbeddingCorpus,
  computeLocalHashEmbedding,
  cosineSimilarity,
  projectVectorsTo2D,
  rankQueryMatches,
  rankTopSimilarPairs,
} from './embeddingEngine';
import { applyExtractionDelta, createEmptyPipelineState } from './ontologyEngine';
import { runLocalExtraction } from './localExtractor';
import type { ThreadMessage } from './types';

test('buildEmbeddingCorpus builds node and message items cleanly', () => {
  const messages: ThreadMessage[] = [
    {
      id: 'm1',
      index: 0,
      sender: 'Alex Kim',
      timestamp: '09:12',
      text: 'Checkout-API reported a timeout in EU-West against Redis-Cache-01.',
    },
    {
      id: 'm2',
      index: 1,
      sender: 'Jordan Lee',
      timestamp: '09:15',
      text: 'Release v2.1.0 rolled out to Checkout-API 10 minutes ago.',
    },
  ];

  let state = createEmptyPipelineState();
  for (const msg of messages) {
    const delta = runLocalExtraction(msg, state);
    state = applyExtractionDelta(state, delta, msg);
  }

  const nodeItems = buildEmbeddingCorpus(state, messages, 'nodes');
  assert.ok(nodeItems.length >= 4);
  assert.ok(nodeItems.some((item) => item.label === 'Checkout-API' && item.text.includes('Service')));

  const msgItems = buildEmbeddingCorpus(state, messages, 'messages');
  assert.equal(msgItems.length, messages.length);
  assert.ok(msgItems[0].text.includes('Alex Kim'));
});

test('cosineSimilarity, PCA projection, and similarity ranking behave deterministically', () => {
  const v1 = computeLocalHashEmbedding('Checkout-API latency spike in EU-West', 128);
  const v2 = computeLocalHashEmbedding('Checkout-API timeout in EU-West cluster', 128);
  const v3 = computeLocalHashEmbedding('Quarterly tax filing submitted to finance desk', 128);

  const simClose = cosineSimilarity(v1, v2);
  const simFar = cosineSimilarity(v1, v3);
  assert.ok(simClose > simFar, `Expected ${simClose} > ${simFar}`);

  const items = [
    { id: '1', label: 'Checkout Latency', category: 'Service', colorHex: '#0d9488', text: 'Checkout-API latency' },
    { id: '2', label: 'Checkout Timeout', category: 'Service', colorHex: '#0d9488', text: 'Checkout-API timeout' },
    { id: '3', label: 'Tax Filing', category: 'Artifact', colorHex: '#7c3aed', text: 'Tax filing' },
  ];

  const projected = projectVectorsTo2D(items, [v1, v2, v3]);
  assert.equal(projected.length, 3);
  for (const pt of projected) {
    assert.ok(pt.x >= -1 && pt.x <= 1);
    assert.ok(pt.y >= -1 && pt.y <= 1);
  }

  const pairs = rankTopSimilarPairs(items, [v1, v2, v3], 3);
  assert.equal(pairs[0].sourceId, '1');
  assert.equal(pairs[0].targetId, '2');

  const queryVec = computeLocalHashEmbedding('Checkout-API latency', 128);
  const matches = rankQueryMatches(queryVec, items, [v1, v2, v3], 3);
  assert.equal(matches[0].id, '1');
});
