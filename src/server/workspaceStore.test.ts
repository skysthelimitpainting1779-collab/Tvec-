import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { WorkspaceStore } from './workspaceStore';
import { applyExtractionDelta, createEmptyPipelineState } from '../pipeline/ontologyEngine';
import { runLocalExtraction } from '../pipeline/localExtractor';
import type { ThreadDataset } from '../pipeline/types';

test('WorkspaceStore persists custom threads, pipeline states, and preferences atomically across instances', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontothread-ws-'));
  try {
    const store1 = new WorkspaceStore(tmpDir);
    const customThread: ThreadDataset = {
      id: 'custom-thread-1',
      title: 'Custom Operations Stream',
      domain: 'General',
      description: 'Unit test thread.',
      messages: [
        {
          id: 'm1',
          index: 0,
          sender: 'Alex Kim',
          timestamp: '09:00',
          text: 'Submitted Invoice-104 to Acme Accounting.',
        },
      ],
    };

    let state = createEmptyPipelineState();
    const delta = runLocalExtraction(customThread.messages[0], state);
    state = applyExtractionDelta(state, delta, customThread.messages[0]);

    const firstSave = store1.saveWorkspace({
      threadId: customThread.id,
      thread: customThread,
      state,
      activeThreadId: customThread.id,
      engine: 'local',
    });
    assert.equal(firstSave.revision, 1);

    const secondSave = store1.saveWorkspace({
      threadId: customThread.id,
      thread: customThread,
      state,
      activeThreadId: customThread.id,
      engine: 'local',
    });
    assert.equal(secondSave.revision, 2);

    const store2 = new WorkspaceStore(tmpDir);
    const snap = store2.getSnapshot();
    assert.equal(snap.activeThreadId, 'custom-thread-1');
    assert.equal(snap.engine, 'local');
    assert.equal(snap.autoSyncRelate, true);
    assert.equal(snap.revisions['custom-thread-1'], 2);
    assert.equal(snap.threads['custom-thread-1']?.title, 'Custom Operations Stream');
    assert.equal(snap.pipelineStates['custom-thread-1']?.processedCount, 1);

    const prefsSnap = store2.savePreferences({ autoSyncRelate: false });
    assert.equal(prefsSnap.autoSyncRelate, false);

    const del = store2.deleteWorkspace('custom-thread-1');
    assert.equal(del.deleted, true);
    assert.equal(del.snapshot.activeThreadId, null);
    assert.equal(del.snapshot.threads['custom-thread-1'], undefined);
    assert.equal(del.snapshot.revisions['custom-thread-1'], undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkspaceStore recovers gracefully from malformed JSON on disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontothread-ws-corrupt-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'workspaces.json'), '{not-valid-json', 'utf8');
    const store = new WorkspaceStore(tmpDir);
    const snap = store.getSnapshot();
    assert.equal(snap.activeThreadId, null);
    assert.deepEqual(snap.threads, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
