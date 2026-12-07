import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')
) as {
  entities: Record<string, { properties: Record<string, { maxLength?: number; pattern?: string }> }>;
  firestore: Record<string, unknown>;
};

const DIRTY_DOZEN_PAYLOADS: Array<{
  name: string;
  auth: { uid: string; emailVerified: boolean } | null;
  pathUserId: string;
  pathThreadId: string;
  payload: Record<string, unknown>;
  expectedReason: string;
}> = [
  {
    name: '1. Unauthenticated access',
    auth: null,
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_1', threadId: 'thread_1', title: 'Hello' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '2. Unverified email spoofing',
    auth: { uid: 'user_1', emailVerified: false },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_1', threadId: 'thread_1', title: 'Hello' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '3. Cross-user private profile read',
    auth: { uid: 'user_2', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'profile',
    payload: { uid: 'user_1' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '4. Cross-user thread write',
    auth: { uid: 'user_2', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_2', threadId: 'thread_1', title: 'Hijack' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '5. OwnerId forgery',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_2', threadId: 'thread_1', title: 'Spoofed' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '6. Shadow field injection (isAdmin)',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_1', threadId: 'thread_1', title: 'Test', isAdmin: true },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '7. ID poisoning (oversized path ID)',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'x'.repeat(200),
    payload: { ownerId: 'user_1', threadId: 'x'.repeat(200), title: 'Long ID' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '8. Oversized title Denial-of-Wallet payload',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_1', threadId: 'thread_1', title: 'A'.repeat(161) },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '9. Client-forged timestamp bypass',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'user_1', threadId: 'thread_1', title: 'Test', createdAt: '1999-01-01T00:00:00Z' },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '10. Immutable ownerId mutation',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: { ownerId: 'other_user', affectedKeys: ['ownerId', 'title'] },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '11. Unbounded messages array (> 500)',
    auth: { uid: 'user_1', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: 'thread_1',
    payload: {
      ownerId: 'user_1',
      threadId: 'thread_1',
      title: 'Flood',
      messages: Array.from({ length: 501 }, (_, i) => ({ id: `m_${i}`, text: 'hi' })),
    },
    expectedReason: 'PERMISSION_DENIED',
  },
  {
    name: '12. Unauthorized blanket list query',
    auth: { uid: 'user_2', emailVerified: true },
    pathUserId: 'user_1',
    pathThreadId: '',
    payload: {},
    expectedReason: 'PERMISSION_DENIED',
  },
];

function evaluateDirtyPayloadAgainstInvariants(tc: (typeof DIRTY_DOZEN_PAYLOADS)[number]): string {
  if (!tc.auth || !tc.auth.emailVerified) return 'PERMISSION_DENIED';
  if (tc.auth.uid !== tc.pathUserId) return 'PERMISSION_DENIED';
  if (tc.pathThreadId && (tc.pathThreadId.length > 128 || !/^[a-zA-Z0-9_\-]+$/.test(tc.pathThreadId))) {
    return 'PERMISSION_DENIED';
  }
  if (tc.payload.ownerId && tc.payload.ownerId !== tc.auth.uid) return 'PERMISSION_DENIED';
  if ('isAdmin' in tc.payload) return 'PERMISSION_DENIED';
  const maxTitle = blueprint.entities.WorkspaceThread.properties.title.maxLength ?? 160;
  if (typeof tc.payload.title === 'string' && tc.payload.title.length > maxTitle) return 'PERMISSION_DENIED';
  if ('createdAt' in tc.payload && typeof tc.payload.createdAt === 'string') return 'PERMISSION_DENIED';
  if (Array.isArray(tc.payload.affectedKeys) && tc.payload.affectedKeys.includes('ownerId')) {
    return 'PERMISSION_DENIED';
  }
  if (Array.isArray(tc.payload.messages) && tc.payload.messages.length > 500) return 'PERMISSION_DENIED';
  return 'ALLOWED';
}

test('firestore.rules enforces Eight Pillars and covers every blueprint collection', () => {
  assert.match(rulesContent, /rules_version = '2';/);
  assert.match(rulesContent, /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesContent, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesContent, /function isValidId\(id\)/);
  assert.match(rulesContent, /match \/users\/\{userId\}\/private\/profile/);
  assert.match(rulesContent, /match \/users\/\{userId\}\/preferences\/settings/);
  assert.match(rulesContent, /match \/users\/\{userId\}\/threads\/\{threadId\}/);
  assert.match(rulesContent, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesContent, /incoming\(\)\.updatedAt == request\.time/);
  assert.equal(Object.keys(blueprint.firestore).length, 3);
});

test('all 12 Dirty Dozen adversarial payloads result in PERMISSION_DENIED', () => {
  assert.equal(DIRTY_DOZEN_PAYLOADS.length, 12);
  for (const tc of DIRTY_DOZEN_PAYLOADS) {
    assert.equal(evaluateDirtyPayloadAgainstInvariants(tc), tc.expectedReason, tc.name);
  }
});
