import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { RelateManager } from './relateService';
import { applyExtractionDelta, createEmptyPipelineState } from '../pipeline/ontologyEngine';
import { runLocalExtraction } from '../pipeline/localExtractor';
import type { ThreadMessage } from '../pipeline/types';

test('RelateManager creates a new .rl database, syncs OntoThread graph, and executes Cypher queries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontothread-relate-'));
  try {
    const manager = new RelateManager(tmpDir);
    const initialList = manager.listDatabases();
    assert.ok(initialList.some((d) => d.name === 'ontothread'));

    const created = manager.createDatabase('incident-graph');
    assert.equal(created.name, 'incident-graph');
    assert.ok(fs.existsSync(path.join(tmpDir, 'incident-graph.rl')));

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
        timestamp: '09:14',
        text: 'Release v2.1.0 rolled out to Checkout-API.',
      },
      {
        id: 'm3',
        index: 2,
        sender: 'Sam Patel',
        timestamp: '09:16',
        text: 'Order-Service also depends on Redis-Cache-01.',
      },
    ];

    let state = createEmptyPipelineState();
    for (const msg of messages) {
      const delta = runLocalExtraction(msg, state);
      state = applyExtractionDelta(state, delta, msg);
    }

    const syncRes = manager.syncState('incident-graph', state, 'Unit Test Thread', true);
    assert.equal(syncRes.database, 'incident-graph');
    assert.ok(syncRes.nodesCreated >= Object.keys(state.nodes).length);
    assert.ok(syncRes.relationshipsCreated >= Object.keys(state.edges).length);

    const queryRes = manager.executeQuery(
      'incident-graph',
      'MATCH (a:Entity)-[r]->(b:Entity) RETURN a.label AS source, type(r) AS predicate, b.label AS target'
    );
    assert.equal(queryRes.columns.length, 3);
    assert.ok(queryRes.rows.length >= 3);

    const schema = manager.introspect('incident-graph');
    assert.ok(schema.classes.length >= 3);
    assert.ok(schema.sampleNodes.length >= 5);

    const emptySync = manager.syncState('incident-graph', createEmptyPipelineState(), 'Cleared Thread', true);
    assert.equal(emptySync.nodesCreated, 0);
    assert.equal(emptySync.relationshipsCreated, 0);
    assert.equal(manager.introspect('incident-graph').nodeCount, 0);

    manager.checkpointAll();
    assert.throws(() => manager.deleteDatabase('ontothread'), /cannot be deleted/i);

    const deleted = manager.deleteDatabase('incident-graph');
    assert.equal(deleted.deleted, 'incident-graph');
    assert.equal(
      manager.listDatabases().some((d) => d.name === 'incident-graph'),
      false
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
