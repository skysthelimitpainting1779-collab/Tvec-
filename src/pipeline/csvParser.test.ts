import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLANK_CSV_TEMPLATE,
  parseCsvMatrix,
  previewCsv,
  threadAndNeedleCsv,
} from './csvParser';

test('parseCsvMatrix handles quoted commas, escaped quotes, and multiline values', () => {
  const csv = `sender,timestamp,text\n"Smith, Alex",09:12,"Ticket ""#42"" opened,\ncheck Billing-API"\nJordan,09:14,Rolled back v2.1.0`;
  const { headers, rows } = parseCsvMatrix(csv);
  assert.deepEqual(headers, ['sender', 'timestamp', 'text']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0], 'Smith, Alex');
  assert.match(rows[0][2], /"#42"/);
  assert.match(rows[0][2], /Billing-API/);
});

test('BLANK_CSV_TEMPLATE provides clean headers without fake sample rows', () => {
  const { headers, rows } = parseCsvMatrix(BLANK_CSV_TEMPLATE);
  assert.ok(headers.includes('text'));
  assert.ok(headers.includes('sender'));
  assert.equal(rows.length, 0);
});

test('threadAndNeedleCsv splits interleaved multi-thread CSV and sorts chronologically + by reply chain', () => {
  const csv = `message_id,thread_id,timestamp,sender,role,reply_to,text
m1,Support-Case,2026-11-12T08:15:00Z,Alex Kim,Support,,"Customer-Portal returned 502 on Invoice-101."
m2,Finance-Sync,2026-11-12T08:20:00Z,Jordan Lee,Finance,,"Approved Budget-2027 for Cloud-Infra."
m3,Support-Case,2026-11-12T08:24:00Z,Sam Patel,Infra,m1,"Restarted Billing-API after Invoice-101 timeout."
m4,Support-Case,2026-11-12T08:18:00Z,Taylor Chen,QA,m1,"Reproduced 502 on Customer-Portal."
m5,Finance-Sync,2026-11-12T08:29:00Z,Jordan Lee,Finance,m2,"Sent Budget-2027 to Legal-Team."
m6,Support-Case,2026-11-12T08:35:00Z,Alex Kim,Support,m4,"Verified Customer-Portal is healthy."`;

  const datasets = threadAndNeedleCsv(csv);
  assert.equal(datasets.length, 2);

  const support = datasets.find((d) => d.title.includes('Support Case'));
  const finance = datasets.find((d) => d.title.includes('Finance Sync'));
  assert.ok(support);
  assert.ok(finance);

  assert.equal(support.messages.length, 4);
  assert.equal(finance.messages.length, 2);

  assert.equal(support.messages[0].sender, 'Alex Kim');
  assert.equal(support.messages[1].sender, 'Taylor Chen');
  assert.equal(support.messages[2].sender, 'Alex Kim');
  assert.equal(support.messages[3].sender, 'Sam Patel');
});

test('threadAndNeedleCsv supports weave_single mode and custom column mapping overrides', () => {
  const raw = `who,when,channel,msg\nAlice,10:05,ops,Check DB-01\nBob,10:01,billing,Restart API`;
  const preview = previewCsv(raw);
  assert.equal(preview.headers.length, 4);

  const single = threadAndNeedleCsv(
    raw,
    { sender: 0, timestamp: 1, threadId: 2, text: 3 },
    { mode: 'weave_single', baseTitle: 'Unified Stream' }
  );
  assert.equal(single.length, 1);
  assert.equal(single[0].title, 'Unified Stream');
  assert.equal(single[0].messages[0].sender, 'Bob');
  assert.equal(single[0].messages[1].sender, 'Alice');
});
