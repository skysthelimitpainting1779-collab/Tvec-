# OntoThread Firestore Security Specification

## Phase 0: Data Invariants & Master Source of Truth

1. **Identity & Ownership**:
   - Every document under `/users/{userId}/...` belongs exclusively to the verified Firebase Auth user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
   - No cross-user reads or blanket `isSignedIn()` reads are permitted anywhere.
   - PII (`email`, `displayName`, `photoURL`) is isolated strictly inside `/users/{userId}/private/profile`.
2. **Thread & Graph Integrity**:
   - A `WorkspaceThread` under `/users/{userId}/threads/{threadId}` must declare `ownerId == request.auth.uid` and `threadId == threadId` (matching path parameter, regex `^[a-zA-Z0-9_\\-]+$`, length `1..128`).
   - All payloads use native Firestore Maps and Lists (no `JSON.stringify` blobs).
   - `revision` must be a non-negative integer; `messages` is bounded (`<= 500`), and all string fields enforce explicit `.size()` bounds matching `firebase-blueprint.json`.
   - `createdAt` and `updatedAt` must equal `request.time` on create; `ownerId`, `threadId`, and `createdAt` are immutable across updates.
3. **Action-Based Updates & Strict Keys**:
   - Document creation enforces exact `hasAll` and `hasOnly` allowlists.
   - Document updates are partitioned into explicit actions (`isGraphSyncAction`, `isTitleEditAction`, `isProfileUpdateAction`, `isPrefsUpdateAction`) with `incoming().diff(existing()).affectedKeys().hasOnly(...)` and always invoke `isValid*(incoming())`.

## The "Dirty Dozen" Adversarial Payloads

1. **Unauthenticated Read / Write**: Missing `request.auth` on `/users/u1/threads/t1` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoofing**: `request.auth.uid == 'u1'` with `request.auth.token.email_verified == false` -> `PERMISSION_DENIED`.
3. **Cross-User PII Leak**: User `u2` reading `/users/u1/private/profile` -> `PERMISSION_DENIED`.
4. **Cross-User Thread Hijack**: User `u2` writing `/users/u1/threads/t1` with `ownerId: 'u2'` -> `PERMISSION_DENIED`.
5. **OwnerId Forgery**: User `u1` creating `/users/u1/threads/t1` with `ownerId: 'u2'` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection**: Creating/updating a thread with extra key `isAdmin: true` or `role: 'superadmin'` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Document path `/users/u1/threads/<1500 chars or ../bad>` failing `isValidId(threadId)` -> `PERMISSION_DENIED`.
8. **Oversized Title / Denial of Wallet**: Thread `title` with length `500` (> 160 limit) -> `PERMISSION_DENIED`.
9. **Client-Forged Timestamp**: Setting `createdAt` or `updatedAt` to a past timestamp instead of server `request.time` -> `PERMISSION_DENIED`.
10. **Immutable Field Mutation**: Updating `ownerId`, `threadId`, or `createdAt` on an existing thread -> `PERMISSION_DENIED`.
11. **Unbounded Array Exhaustion**: Submitting `messages` array with `501` elements (> 500 cap) -> `PERMISSION_DENIED`.
12. **Blanket List Query Scraping**: Listing `/users/u1/threads` by `u2` or without `resource.data.ownerId == request.auth.uid` -> `PERMISSION_DENIED`.

## Verification Runner

See `firestore.rules.test.ts` for automated schema/payload invariant checks against all 12 Dirty Dozen cases and rule structure assertions, paired with `npx eslint firestore.rules` via `@firebase/eslint-plugin-security-rules`.
