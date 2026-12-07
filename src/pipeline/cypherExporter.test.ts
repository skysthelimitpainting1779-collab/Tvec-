import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRelateSyncStatements,
  exportOntologyCypher,
  sanitizeCypherLabel,
  sanitizeCypherRelType,
} from './cypherExporter';
import { applyExtractionDelta, createEmptyPipelineState } from './ontologyEngine';
import { runLocalExtraction } from './localExtractor';
import type { ThreadMessage } from './types';

test('sanitizeCypherLabel and sanitizeCypherRelType produce valid Cypher identifiers', () => {
  assert.equal(sanitizeCypherLabel('Service'), 'Service');
  assert.equal(sanitizeCypherLabel('123Bad-Class'), 'Entity_123Bad_Class');
  assert.equal(sanitizeCypherRelType('deployed_to'), 'DEPLOYED_TO');
  assert.equal(sanitizeCypherRelType('reported-on 2'), 'REPORTED_ON_2');
});

test('buildRelateSyncStatements and exportOntologyCypher cover classes, predicates, nodes, and edges', () => {
  const messages: ThreadMessage[] = [
    {
      id: 'm1',
      index: 0,
      sender: 'Alex Kim',
      timestamp: '09:12',
      text: 'Alert triggered in EU-West: Checkout-API p99 latency crossed 4200ms.',
    },
    {
      id: 'm2',
      index: 1,
      sender: 'Jordan Lee',
      timestamp: '09:14',
      text: 'Release v2.1.0 rolled out to Checkout-API against Redis-Cache-01.',
    },
  ];
  let state = createEmptyPipelineState();
  for (const msg of messages) {
    const delta = runLocalExtraction(msg, state);
    state = applyExtractionDelta(state, delta, msg);
  }

  const stmts = buildRelateSyncStatements(state, 'API Test Thread');
  assert.ok(stmts.some((s) => s.cypher.includes(':OntologyClass')));
  assert.ok(stmts.some((s) => s.cypher.includes(':OntologyPredicate')));
  assert.ok(stmts.some((s) => s.cypher.includes(':Entity')));
  assert.ok(stmts.some((s) => s.cypher.includes('CREATE (a)-[:')));

  const cypherText = exportOntologyCypher(state, 'API Test Thread');
  assert.ok(cypherText.includes('Checkout-API'));
  assert.ok(cypherText.includes('DEPLOYED_TO') || cypherText.includes('ASSOCIATED_WITH'));
});
