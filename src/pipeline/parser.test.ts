import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRawThreadText } from './parser';

test('parseRawThreadText parses timestamped chat transcripts with roles', () => {
  const raw = `
[09:12] Priya Nair (On-Call SRE): Alert triggered in EU-West for Checkout-API.
[09:14] Marcus Vance: Release v2.14.0 rolled out 18 minutes ago.
`;
  const messages = parseRawThreadText(raw, 'test');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, 'Priya Nair');
  assert.equal(messages[0].role, 'On-Call SRE');
  assert.equal(messages[0].timestamp, '09:12');
  assert.match(messages[0].text, /Checkout-API/);
  assert.equal(messages[1].index, 1);
});

test('parseRawThreadText parses JSON message array input', () => {
  const raw = JSON.stringify([
    { sender: 'Alice', text: 'Service A depends on Redis-01', timestamp: '10:00' },
    { author: 'Bob', message: 'Restarting Redis-01 now' },
  ]);
  const messages = parseRawThreadText(raw, 'json');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, 'Alice');
  assert.equal(messages[1].sender, 'Bob');
  assert.equal(messages[1].text, 'Restarting Redis-01 now');
});

test('parseRawThreadText merges multi-line continuation lines onto previous message', () => {
  const raw = `
Elena: Let's verify Fraud-Scorer.
It reads from Kafka-Orders.
Marcus: Confirmed.
`;
  const messages = parseRawThreadText(raw, 'cont');
  assert.equal(messages.length, 2);
  assert.match(messages[0].text, /Kafka-Orders/);
});
