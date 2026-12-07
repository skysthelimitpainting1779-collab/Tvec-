import test from 'node:test';
import assert from 'node:assert/strict';
import { runLocalExtraction } from './localExtractor';
import { applyExtractionDelta, createEmptyPipelineState } from './ontologyEngine';
import type { ThreadMessage } from './types';

test('runLocalExtraction sequentially processes a multi-message thread into coherent ontology & graph', () => {
  const messages: ThreadMessage[] = [
    {
      id: 't1',
      index: 0,
      sender: 'Alex Kim',
      role: 'Engineer',
      timestamp: '09:12',
      text: 'Alert triggered in EU-West: Checkout-API latency hit 4200ms.',
    },
    {
      id: 't2',
      index: 1,
      sender: 'Jordan Lee',
      role: 'Release',
      timestamp: '09:14',
      text: 'Release v2.14.0 rolled out to Checkout-API against Redis-Cache-01.',
    },
    {
      id: 't3',
      index: 2,
      sender: 'Sam Patel',
      role: 'Lead',
      timestamp: '09:18',
      text: 'Assigned Postmortem-402 to Jordan Lee and rolled back to v2.13.8.',
    },
  ];
  let state = createEmptyPipelineState();

  for (const msg of messages) {
    const delta = runLocalExtraction(msg, state);
    state = applyExtractionDelta(state, delta, msg);
  }

  assert.equal(state.processedCount, messages.length);
  assert.ok(Object.keys(state.nodes).length >= 5);
  assert.ok(Object.keys(state.edges).length >= 3);
  assert.ok(state.classes['Person'] !== undefined);
  assert.ok(state.classes['Release'] !== undefined);
  assert.ok(Object.keys(state.predicates).length >= 2);
});

test('runLocalExtraction preserves hyphenated identifiers without splitting leading verbs', () => {
  const state = createEmptyPipelineState();
  const delta = runLocalExtraction(
    {
      id: 'm4',
      index: 1,
      sender: 'Taylor Chen',
      role: 'Operations',
      timestamp: '08:18',
      text: 'Submitted Invoice-Form-22B to EU-West-Office for Shipment-884.',
    },
    state
  );

  const names = delta.entities.map((e) => e.canonicalName);
  assert.ok(!names.includes('Submitted Invoice'));
  assert.ok(names.includes('Invoice-Form-22B'));
  assert.ok(names.includes('EU-West-Office'));
  assert.ok(names.includes('Shipment-884'));
  const formEntity = delta.entities.find((e) => e.canonicalName === 'Invoice-Form-22B');
  assert.equal(formEntity?.className, 'Artifact');
});

test('runLocalExtraction ignores conversational Title Case fragments while typing services and people', () => {
  const state = createEmptyPipelineState();
  const delta = runLocalExtraction(
    {
      id: 'm5',
      index: 0,
      sender: 'Johnny',
      timestamp: '09:00',
      text: 'The Honest Truth Before This App: What Most People miss. Send on Cash App or Google Calendar with Elena Rostova.',
    },
    state
  );

  const byName = new Map(delta.entities.map((e) => [e.canonicalName, e.className]));
  assert.equal(byName.get('Johnny'), 'Person');
  assert.equal(byName.get('Elena Rostova'), 'Person');
  assert.equal(byName.get('Cash App'), 'Service');
  assert.equal(byName.get('Google Calendar'), 'Service');
  assert.equal(byName.has('The Honest Truth'), false);
  assert.equal(byName.has('Before This App'), false);
  assert.equal(byName.has('What Most People'), false);
});

