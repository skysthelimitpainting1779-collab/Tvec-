import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { ExtractionEngine, PipelineState, ThreadDataset, ThreadMessage } from '../pipeline/types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  buildFirestoreThreadDocPayload,
  clampString,
  sanitizeFirestoreId,
  sanitizeMessagesForFirestore,
  sanitizePipelineStateForFirestore,
  stripUndefinedDeep,
} from './firestorePayload';

export {
  buildFirestoreThreadDocPayload,
  sanitizeFirestoreId,
  sanitizeMessagesForFirestore,
  sanitizePipelineStateForFirestore,
  stripUndefinedDeep,
};

// Serialize writes per Firestore document path to prevent getDoc -> setDoc TOCTOU races
const docWriteLocks = new Map<string, Promise<void>>();
// Track synced profile fingerprints per UID to avoid duplicate reads/writes on auth events
const syncedProfileFingerprints = new Map<string, string>();

function withDocLock<T>(path: string, task: () => Promise<T>): Promise<T> {
  const previous = docWriteLocks.get(path) ?? Promise.resolve();
  let resultPromise: Promise<T>;
  const chained = previous
    .catch(() => undefined)
    .then(() => task());
  resultPromise = chained;
  const tail = chained.then(
    () => undefined,
    () => undefined
  );
  docWriteLocks.set(path, tail);
  void tail.finally(() => {
    if (docWriteLocks.get(path) === tail) {
      docWriteLocks.delete(path);
    }
  });
  return resultPromise;
}

export async function ensurePrivateProfile(user: User): Promise<void> {
  if (!user.uid || !user.email) return;
  const uid = sanitizeFirestoreId(user.uid);
  const email = clampString(user.email, 320);
  const displayName = user.displayName ? clampString(user.displayName, 120) : null;
  const photoURL = user.photoURL ? clampString(user.photoURL, 512) : null;

  const fingerprint = `${uid}|${email}|${displayName ?? ''}|${photoURL ?? ''}`;
  if (syncedProfileFingerprints.get(uid) === fingerprint) {
    return;
  }

  const path = `users/${uid}/private/profile`;

  await withDocLock(path, async () => {
    if (syncedProfileFingerprints.get(uid) === fingerprint) {
      return;
    }

    const ref = doc(db, 'users', uid, 'private', 'profile');
    let exists = false;

    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }

    if (!exists) {
      try {
        await setDoc(ref, {
          uid,
          email,
          displayName,
          photoURL,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      try {
        await updateDoc(ref, {
          email,
          displayName,
          photoURL,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }

    syncedProfileFingerprints.set(uid, fingerprint);
  });
}

export async function saveFirestorePreferences(
  uid: string,
  prefs: {
    activeThreadId?: string | null;
    engine: ExtractionEngine;
    autoSyncRelate: boolean;
  }
): Promise<void> {
  const cleanUid = sanitizeFirestoreId(uid);
  const path = `users/${cleanUid}/preferences/settings`;

  await withDocLock(path, async () => {
    const ref = doc(db, 'users', cleanUid, 'preferences', 'settings');
    let exists = false;

    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }

    const activeThreadId = prefs.activeThreadId ? sanitizeFirestoreId(prefs.activeThreadId) : null;
    const engine: ExtractionEngine = prefs.engine === 'gemini' ? 'gemini' : 'local';
    const autoSyncRelate = Boolean(prefs.autoSyncRelate);

    if (!exists) {
      try {
        await setDoc(ref, {
          ownerId: cleanUid,
          activeThreadId,
          engine,
          autoSyncRelate,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      try {
        await updateDoc(ref, {
          activeThreadId,
          engine,
          autoSyncRelate,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  });
}

export async function saveFirestoreThread(
  uid: string,
  thread: ThreadDataset,
  state: PipelineState,
  revision: number,
  engine: ExtractionEngine
): Promise<void> {
  const cleanUid = sanitizeFirestoreId(uid);
  const cleanThreadId = sanitizeFirestoreId(thread.id);
  const path = `users/${cleanUid}/threads/${cleanThreadId}`;

  await withDocLock(path, async () => {
    const ref = doc(db, 'users', cleanUid, 'threads', cleanThreadId);
    let exists = false;

    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }

    const payload = buildFirestoreThreadDocPayload({
      ownerId: cleanUid,
      threadId: cleanThreadId,
      thread,
      state,
      revision,
      engine,
    });

    if (!exists) {
      try {
        await setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      try {
        await updateDoc(ref, {
          title: payload.title,
          domain: payload.domain,
          description: payload.description,
          revision: payload.revision,
          engine: payload.engine,
          messages: payload.messages,
          pipelineState: payload.pipelineState,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  });
}

export async function deleteFirestoreThread(uid: string, threadId: string): Promise<void> {
  const cleanUid = sanitizeFirestoreId(uid);
  const cleanThreadId = sanitizeFirestoreId(threadId);
  const path = `users/${cleanUid}/threads/${cleanThreadId}`;
  await withDocLock(path, async () => {
    const ref = doc(db, 'users', cleanUid, 'threads', cleanThreadId);
    try {
      await deleteDoc(ref);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

export interface RemoteFirestoreThreadRecord {
  thread: ThreadDataset;
  state: PipelineState;
  revision: number;
  engine: ExtractionEngine;
}

export interface RemoteFirestorePreferences {
  activeThreadId: string | null;
  engine: ExtractionEngine;
  autoSyncRelate: boolean;
}

export function subscribeUserWorkspaces(
  uid: string,
  callbacks: {
    onThreadsSnapshot: (records: RemoteFirestoreThreadRecord[]) => void;
    onPreferencesSnapshot: (prefs: RemoteFirestorePreferences | null) => void;
    onError: (err: Error) => void;
  }
): Unsubscribe {
  const cleanUid = sanitizeFirestoreId(uid);
  const threadsPath = `users/${cleanUid}/threads`;
  const prefsPath = `users/${cleanUid}/preferences/settings`;

  const threadsQuery = query(
    collection(db, 'users', cleanUid, 'threads'),
    where('ownerId', '==', cleanUid),
    limit(50)
  );

  const unsubThreads = onSnapshot(
    threadsQuery,
    (snapshot) => {
      const records: RemoteFirestoreThreadRecord[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Record<string, unknown>;
        const id = typeof data.threadId === 'string' ? data.threadId : docSnap.id;
        records.push({
          thread: {
            id,
            title: typeof data.title === 'string' ? data.title : 'Untitled Thread',
            domain: typeof data.domain === 'string' ? data.domain : 'General',
            description: typeof data.description === 'string' ? data.description : '',
            messages: Array.isArray(data.messages) ? (data.messages as ThreadMessage[]) : [],
          },
          state: (data.pipelineState as PipelineState) ?? {
            nodes: {},
            edges: {},
            classes: {},
            predicates: {},
            deltas: [],
            processedCount: 0,
            highlights: null,
          },
          revision: typeof data.revision === 'number' ? data.revision : 0,
          engine: data.engine === 'gemini' ? 'gemini' : 'local',
        });
      });
      callbacks.onThreadsSnapshot(records);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, threadsPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const unsubPrefs = onSnapshot(
    doc(db, 'users', cleanUid, 'preferences', 'settings'),
    (docSnap) => {
      if (!docSnap.exists()) {
        callbacks.onPreferencesSnapshot(null);
        return;
      }
      const data = docSnap.data() as Record<string, unknown>;
      callbacks.onPreferencesSnapshot({
        activeThreadId: typeof data.activeThreadId === 'string' ? data.activeThreadId : null,
        engine: data.engine === 'gemini' ? 'gemini' : 'local',
        autoSyncRelate: typeof data.autoSyncRelate === 'boolean' ? data.autoSyncRelate : true,
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, prefsPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    unsubThreads();
    unsubPrefs();
  };
}
