import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AtlasBackend } from './atlasStore.ts';
import { sha256Hex } from './annotator.ts';
import { DEFAULT_ONTOLOGY_V1 } from './ontologyRegistry.ts';
import { resolveSurrealConnectionPlan } from './surrealSchema.ts';

test('1. Historical leakage: asOfSeq strict cutoff prevents future leakage across context, wiki, graph, and replay', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-leakage';

  try {
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'm1',
      sender: 'Alex Kim',
      timestampLabel: '09:00',
      rawText: 'EU-West Checkout-API is degraded with 4200ms latency.',
    });
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'm2',
      sender: 'Jordan Lee',
      timestampLabel: '09:05',
      rawText: 'Release v2.14.0 deployed to Checkout-API and caused by Redis-Cache-01 timeout.',
    });
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'm3',
      sender: 'Sam Patel',
      timestampLabel: '09:10',
      rawText: 'Emergency Rollback-99 started by Sam Patel.',
    });
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'm4',
      sender: 'Jordan Lee',
      timestampLabel: '09:20',
      rawText: 'Checkout-API recovered and is healthy after rollback to v2.13.8.',
    });

    // Query strictly at historical clock seq=2 (before m3 & m4 happened!)
    const snapAt2 = await atlas.getStateAsOf(ws, 2, 'global');
    assert.equal(snapAt2.asOfSeq, 2);
    assert.equal(snapAt2.virtualClockSeq, 4);
    assert.equal(snapAt2.evidence.length, 2);
    assert.ok(!snapAt2.evidence.some((e) => e.seq > 2));
    assert.ok(!snapAt2.entities.some((e) => e.canonicalName.includes('v2.13.8')));
    assert.ok(!snapAt2.propositions.some((p) => p.claimText.includes('healthy')));

    // Crucial: at seq=2, Checkout-API's degraded status was NOT YET superseded by seq=4!
    const statusAt2 = snapAt2.propositions.find(
      (p) => p.predicate === 'has_status' && p.claimText.includes('degraded')
    );
    assert.ok(statusAt2, 'Expected degraded proposition at seq=2');
    assert.equal(statusAt2.status, 'active');
    assert.equal(statusAt2.validToSeq, undefined);

    // Compiled wiki page & agent context at seq=2 must NOT leak v2.13.8, Sam Patel, or healthy!
    const compiledAt2 = await atlas.compileAgentContext({
      workspaceId: ws,
      query: 'Checkout-API status v2.13.8 Sam Patel healthy',
      perspectiveId: 'global',
      asOfSeq: 2,
    });
    assert.equal(compiledAt2.asOfSeq, 2);
    assert.ok(!compiledAt2.contextBriefMarkdown.includes('healthy'));
    assert.ok(!compiledAt2.contextBriefMarkdown.includes('v2.13.8'));
    assert.ok(!compiledAt2.contextBriefMarkdown.includes('Sam Patel'));
    assert.ok(!compiledAt2.wikiPages.some((w) => w.compiledAtSeq > 2));

    // Native graph traversal at seq=2 must not reveal rolled_back_to v2.13.8 edge from seq=4
    const checkoutEnt = snapAt2.entities.find((e) => e.canonicalName === 'Checkout-API');
    assert.ok(checkoutEnt);
    const traversalAt2 = await atlas.traverseEntityNeighbors({
      workspaceId: ws,
      entityId: checkoutEnt.entityId,
      perspectiveId: 'global',
      asOfSeq: 2,
    });
    assert.ok(!traversalAt2.outgoing.some((o) => o.edge.predicate === 'rolled_back_to'));

    // Full deterministic historical replay up to seq=2 matches snapshot at seq=2
    const replayedAt2 = await atlas.replayUpToClock(ws, 2, 'ws-leakage-replay-2');
    assert.equal(replayedAt2.evidence.length, 2);
    assert.equal(replayedAt2.virtualClockSeq, 2);
    assert.ok(
      replayedAt2.propositions.some(
        (p) => p.predicate === 'has_status' && p.status === 'active' && p.claimText.includes('degraded')
      )
    );
  } finally {
    await atlas.close();
  }
});

test('2. Evidence integrity & overlapping annotations: SurrealDB immutable_guard blocks mutation and preserves exact spans', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-integrity';

  try {
    const rawText = 'Dr. Maya Lin inspected EU-West Checkout-API latency hit 4200ms.';
    const out = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'ev-1',
      sender: 'Alex Kim',
      timestampLabel: '10:00',
      rawText,
    });
    assert.equal(out.accepted, true);
    assert.equal(out.evidence.sha256, sha256Hex(rawText));

    // Verify overlapping color-coded annotations exist and match exact character offsets
    const anns = out.proposal.annotations;
    assert.ok(anns.length >= 4);
    for (const ann of anns) {
      assert.equal(rawText.slice(ann.startOffset, ann.endOffset), ann.exactSpan);
      assert.match(ann.colorHex, /^#[0-9A-Fa-f]{6}$/);
    }
    const overlapping = anns.filter((a) => a.overlappingWith.length > 0);
    assert.ok(
      overlapping.length >= 2,
      'Expected overlapping spans (e.g. "Dr. Maya Lin"/"Maya Lin" and "EU-West Checkout-API"/"EU-West")'
    );

    // Verify SurrealDB engine-level immutable_guard rejects direct UPDATE & DELETE on evidence_entry!
    const db = atlas.getSurreal();
    await assert.rejects(
      async () => {
        await db
          .query('UPDATE evidence_entry SET raw_text = "tampered" WHERE workspace_id = $ws', {
            ws,
          })
          .collect();
      },
      /immutable/i
    );
    await assert.rejects(
      async () => {
        await db
          .query('DELETE evidence_entry WHERE workspace_id = $ws', { ws })
          .collect();
      },
      /immutable/i
    );
  } finally {
    await atlas.close();
  }
});

test('3. Supersession & dependency tracking: resolution updates version interpretations, record supersedes_rel, and flag dependents', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-supersede';

  try {
    // Message 1: Checkout-API is degraded
    const s1 = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'sup-1',
      sender: 'Alex Kim',
      timestampLabel: '08:00',
      rawText: 'Checkout-API is degraded.',
    });
    assert.equal(s1.accepted, true);

    // Message 2: Incident Claim caused by Checkout-API depends on Checkout-API's active status
    const s2 = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'sup-2',
      sender: 'Jordan Lee',
      timestampLabel: '08:05',
      rawText: 'Incident-402 on Checkout-API caused by Redis-Cache-01 overload.',
    });
    assert.equal(s2.accepted, true);

    // Message 3: Temporal resolution -> Checkout-API recovered & healthy
    const s3 = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'sup-3',
      sender: 'Sam Patel',
      timestampLabel: '08:15',
      rawText: 'Checkout-API recovered and is now healthy.',
    });
    assert.equal(s3.accepted, true);
    assert.ok(s3.supersededProps.length >= 1, 'Expected degraded proposition to be superseded');
    assert.ok(
      s3.supersededProps[0].flaggedDependents.length >= 1,
      'Expected downstream proposition depending on Checkout-API degraded state to be flagged'
    );

    const snap = await atlas.getStateAsOf(ws, 3, 'global');
    const oldStatus = snap.propositions.find(
      (p) => p.predicate === 'has_status' && p.claimText.includes('degraded')
    );
    const newStatus = snap.propositions.find(
      (p) => p.predicate === 'has_status' && p.claimText.includes('healthy')
    );
    assert.equal(oldStatus?.status, 'superseded');
    assert.equal(oldStatus?.validToSeq, 3);
    assert.equal(oldStatus?.supersededBy, newStatus?.propId);
    assert.equal(newStatus?.status, 'active');
    assert.equal(newStatus?.interpretationVersion, 2);
    assert.equal(newStatus?.supersedes, oldStatus?.propId);

    // Verify SurrealDB supersedes_rel edge actually exists
    const supRelRaw = await atlas
      .getSurreal()
      .query('SELECT * FROM supersedes_rel WHERE workspace_id = $ws', { ws })
      .collect();
    const supRels = Array.isArray(supRelRaw[0]) ? supRelRaw[0] : [];
    assert.ok(supRels.length >= 1);
  } finally {
    await atlas.close();
  }
});

test('4. Graph consistency & deterministic validators block invalid ontology, provenance tampering, clock violations, and stale state versions', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-validators';

  try {
    const meta = await atlas.ensureWorkspaceInitialized(ws);
    const rawText = 'Checkout-API latency spiked.';
    const validEvidence = {
      workspaceId: ws,
      messageId: 'val-1',
      seq: 1,
      sender: 'Alex Kim',
      timestampLabel: '12:00',
      rawText,
      sha256: sha256Hex(rawText),
      perspectiveId: 'global',
      threadId: 't1',
      immutable: true as const,
      createdAt: new Date().toISOString(),
    };

    // Case A: Bad character offset (provenance violation) + stale state version + invalid ontology class + out-of-order seq
    const badProposal = {
      proposalId: 'bad-prop-1',
      workspaceId: ws,
      perspectiveId: 'global',
      evidenceSeq: 99, // clock violation (expected 1)
      ontologyVersion: DEFAULT_ONTOLOGY_V1.version,
      expectedStateVersion: meta.schemaVersion + 5, // state version violation
      annotations: [
        {
          workspaceId: ws,
          annotationId: 'bad-ann-1',
          evidenceSeq: 99,
          messageId: 'val-1',
          perspectiveId: 'global',
          ontologyVersion: DEFAULT_ONTOLOGY_V1.version,
          startOffset: 0,
          endOffset: 5,
          exactSpan: 'WRONG_TEXT', // provenance slice violation
          entityType: 'UnregisteredAlienClass', // ontology class violation
          colorHex: '#000000',
          canonicalHint: 'WRONG_TEXT',
          confidence: 0.9,
          uncertainty: 0.1,
          overlappingWith: [],
          status: 'active' as const,
          createdAt: new Date().toISOString(),
        },
      ],
      entities: [
        {
          entityId: 'ent_bad',
          canonicalName: 'BadEntity',
          entityType: 'UnregisteredAlienClass',
          parentType: 'Thing',
          aliases: [],
          attributes: {},
          confidence: 0.9,
          uncertainty: 0.1,
        },
      ],
      propositions: [],
      relations: [],
    };

    const out = await atlas.evaluateAndCommitProposal({
      evidence: { ...validEvidence, sha256: 'tampered_digest' },
      proposal: badProposal,
    });
    assert.equal(out.accepted, false);
    assert.equal(out.decision.decision, 'rejected');
    assert.equal(out.validatorReport.valid, false);
    const failedNames = out.validatorReport.checks.filter((c) => !c.passed).map((c) => c.name);
    assert.ok(failedNames.includes('temporalVisibility'));
    assert.ok(failedNames.includes('ontologyConstraints'));
    assert.ok(failedNames.includes('sourceProvenance'));
    assert.ok(failedNames.includes('stateVersionCompatibility'));

    // Ensure zero partial mutation leaked into SurrealDB!
    const snap = await atlas.getStateAsOf(ws, undefined, 'global');
    assert.equal(snap.virtualClockSeq, 0);
    assert.equal(snap.evidence.length, 0);
    assert.equal(snap.entities.length, 0);
  } finally {
    await atlas.close();
  }
});

test('5. Perspective isolation: competing accounts remain isolated per perspectiveId and independently attributed in cross-perspective compilation', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-perspectives';

  try {
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'p1',
      sender: 'Alice Chen',
      timestampLabel: '14:00',
      perspectiveId: 'witness:alice',
      rawText: 'Checkout-API is degraded.',
    });
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'p2',
      sender: 'Bob Rivera',
      timestampLabel: '14:01',
      perspectiveId: 'witness:bob',
      rawText: 'Checkout-API is healthy and stable.',
    });

    const aliceView = await atlas.getStateAsOf(ws, 2, 'witness:alice');
    const bobView = await atlas.getStateAsOf(ws, 2, 'witness:bob');

    assert.equal(aliceView.entities.some((e) => e.canonicalName === 'Bob Rivera'), false);
    assert.equal(bobView.entities.some((e) => e.canonicalName === 'Alice Chen'), false);

    assert.equal(
      aliceView.propositions.some((p) => p.predicate === 'has_status' && p.claimText.includes('degraded')),
      true
    );
    assert.equal(
      aliceView.propositions.some((p) => p.claimText.includes('healthy')),
      false
    );
    assert.equal(
      bobView.propositions.some((p) => p.predicate === 'has_status' && p.claimText.includes('healthy')),
      true
    );
    assert.equal(
      bobView.propositions.some((p) => p.claimText.includes('degraded')),
      false
    );

    // Cross-perspective query returns both accounts with separate attribution
    const allContext = await atlas.compileAgentContext({
      workspaceId: ws,
      query: 'Checkout-API',
      perspectiveId: '__all__',
    });
    assert.ok(allContext.activePropositions.some((p) => p.perspectiveId === 'witness:alice'));
    assert.ok(allContext.activePropositions.some((p) => p.perspectiveId === 'witness:bob'));
  } finally {
    await atlas.close();
  }
});

test('6. Conflict resolution: contradiction creates open ConflictCase, resolution supersedes losing claim and updates uncertainty & wiki', async () => {
  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  const ws = 'ws-conflicts';

  try {
    // Message 1: Postmortem-402 assigned to Alex Kim
    const s1 = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'c1',
      sender: 'Sam Patel',
      timestampLabel: '15:00',
      rawText: 'Postmortem-402 is assigned to Alex Kim.',
    });
    assert.equal(s1.conflictsCreated.length, 0);

    // Message 2: Contradictory direct claim (not marked as reassignment) -> Postmortem-402 assigned to Jordan Lee
    const s2 = await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'c2',
      sender: 'Taylor Chen',
      timestampLabel: '15:05',
      rawText: 'Postmortem-402 is assigned to Jordan Lee.',
    });
    assert.equal(s2.decision.decision, 'queued_conflict');
    assert.equal(s2.conflictsCreated.length, 1);

    const conflict = s2.conflictsCreated[0];
    const snapDuringConflict = await atlas.getStateAsOf(ws, 2, 'global');
    assert.equal(snapDuringConflict.conflicts.filter((c) => c.status === 'open').length, 1);
    const propA = snapDuringConflict.propositions.find((p) => p.propId === conflict.propAId);
    const propB = snapDuringConflict.propositions.find((p) => p.propId === conflict.propBId);
    assert.equal(propA?.status, 'contested');
    assert.equal(propB?.status, 'contested');
    assert.ok((propB?.uncertainty ?? 0) >= 0.55);

    // Resolve conflict by superseding A in favor of B (Jordan Lee)
    const resolved = await atlas.resolveConflict({
      workspaceId: ws,
      conflictId: conflict.conflictId,
      resolution: 'supersede_a',
      note: 'Confirmed Jordan Lee is owner.',
    });
    assert.equal(resolved.status, 'resolved_supersede_a');

    const snapAfter = await atlas.getStateAsOf(ws, undefined, 'global');
    const propAAfter = snapAfter.propositions.find((p) => p.propId === conflict.propAId);
    const propBAfter = snapAfter.propositions.find((p) => p.propId === conflict.propBId);
    assert.equal(propAAfter?.status, 'superseded');
    assert.equal(propBAfter?.status, 'active');
    assert.ok((propBAfter?.uncertainty ?? 1) < 0.2);
  } finally {
    await atlas.close();
  }
});

test('7. Failure recovery & SurrealKV disk persistence across restarts', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-surreal-'));

  try {
    let atlas = await AtlasBackend.create({ dataDir: tempDir });
    const ws = 'ws-recovery';

    // Commit message #1 cleanly
    await atlas.ingestEvidence({
      workspaceId: ws,
      messageId: 'r1',
      sender: 'Alex Kim',
      timestampLabel: '16:00',
      rawText: 'Checkout-API is degraded in US-East.',
    });

    // Inject crash mid-transaction for message #2 -> must abort atomically
    await assert.rejects(
      async () => {
        await atlas.ingestEvidence({
          workspaceId: ws,
          messageId: 'r2-crash',
          sender: 'Jordan Lee',
          timestampLabel: '16:05',
          rawText: 'Payment-Gateway offline.',
          injectFailureAt: 'during_tx',
        });
      },
      /Simulated crash/i
    );

    // Verify Payment-Gateway did NOT leak into state
    const afterCrash = await atlas.getStateAsOf(ws, undefined, 'global');
    assert.equal(afterCrash.virtualClockSeq, 1);
    assert.equal(afterCrash.evidence.length, 1);
    assert.equal(afterCrash.entities.some((e) => e.canonicalName === 'Payment-Gateway'), false);

    // Inject post-commit crash before tx_journal update on message #2
    await assert.rejects(
      async () => {
        await atlas.ingestEvidence({
          workspaceId: ws,
          messageId: 'r2-ok',
          sender: 'Jordan Lee',
          timestampLabel: '16:06',
          rawText: 'Release v2.15.0 deployed to Checkout-API.',
          injectFailureAt: 'after_tx_before_journal_commit',
        });
      },
      /Simulated crash after ACID commit/i
    );

    // Close SurrealKV DB completely and reopen from disk!
    await atlas.close();
    atlas = await AtlasBackend.create({ dataDir: tempDir });

    const recReport = await atlas.recoverFromFailure(ws);
    assert.equal(recReport.consistent, true);
    assert.equal(recReport.virtualClockSeq, 2);
    assert.equal(recReport.maxCommittedEvidenceSeq, 2);
    assert.equal(recReport.reconciledTxIds.length, 1);

    const reopenedSnap = await atlas.getStateAsOf(ws, undefined, 'global');
    assert.equal(reopenedSnap.evidence.length, 2);
    assert.ok(reopenedSnap.entities.some((e) => e.canonicalName === 'v2.15.0'));

    await atlas.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('8. Connection planning: supports embedded SurrealKV defaults and remote SurrealDB token/user auth safely', async () => {
  const remoteTokenPlan = resolveSurrealConnectionPlan({
    endpoint: 'wss://atlas-cloud.example.surreal.cloud/rpc',
    namespace: 'prod_ns',
    database: 'prod_db',
    token: 'jwt.example.token',
  });
  assert.equal(remoteTokenPlan.mode, 'remote');
  assert.equal(remoteTokenPlan.displayTarget, 'wss://atlas-cloud.example.surreal.cloud');
  assert.equal(remoteTokenPlan.authMode, 'token');
  assert.equal(remoteTokenPlan.namespace, 'prod_ns');
  assert.equal(remoteTokenPlan.database, 'prod_db');

  const credsPlan = resolveSurrealConnectionPlan({
    endpoint: 'https://cloud.surrealdb.example/rpc',
    username: 'atlas_admin',
    password: 'secret-value',
    authLevel: 'database',
  });
  assert.equal(credsPlan.mode, 'remote');
  assert.equal(credsPlan.authMode, 'credentials');
  assert.equal(credsPlan.authLevel, 'database');

  const atlas = await AtlasBackend.create({ endpoint: 'mem://' });
  try {
    const summary = atlas.getConnectionSummary();
    assert.equal(summary.mode, 'memory');
    assert.equal(summary.displayTarget, 'mem://');
    assert.equal(Object.prototype.hasOwnProperty.call(summary, 'endpoint'), false);
  } finally {
    await atlas.close();
  }
});
