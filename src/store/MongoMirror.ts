import { getFirestore } from "firebase-admin/firestore";
import type { ChangeStream, ChangeStreamDocument, Collection } from "mongodb";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { firebaseReady } from "../firebase/firebaseIntegration.js";
import { nslRouterCollection, type MongoNslRouterDoc } from "./mongo.js";
import { fromMongo } from "./convert.js";
import { storeIsMongo } from "./NslRouterStore.js";

/**
 * The way back from STORE=mongo: keeps Firestore `nsl-router` a copy of MongoDB, the
 * reverse of FirestoreMirror.ts. While it runs, going back to Firestore is
 * `STORE=firestore` + a restart, with nothing lost.
 *
 * - A MongoDB change stream is opened first, then a full sync copies every MongoDB
 *   document to Firestore (whole-document set, so removed fields go too) and deletes
 *   the Firestore documents MongoDB does not have. Changes that came in meanwhile are
 *   applied after it, in order: each one writes the document as it is now in MongoDB
 *   (updateLookup), or deletes it.
 * - Any failure (stream error, a write lost) closes the stream and starts over with a
 *   backoff: the new full sync repairs whatever was missed. Never touches a request.
 * - An empty MongoDB never empties Firestore: the full sync refuses and retries.
 *
 * Runs with STORE=mongo when Firebase is configured, unless FIRESTORE_MIRROR=off (the
 * Firebase cutoff turns it off first). Change streams need a replica set (Atlas is one).
 */

let stream: ChangeStream<MongoNslRouterDoc> | null = null;
let current: object | null = null;
let queue: Promise<void> = Promise.resolve();
let restartTimer: NodeJS.Timeout | null = null;
let restartDelayMs = 5_000;
const MAX_RESTART_DELAY_MS = 5 * 60_000;
const FIRESTORE_BATCH = 400; // a Firestore batch holds 500 writes at most

let targetCollection = NSL_ROUTER_COLLECTION;
let sourceCollection: () => Promise<Collection<MongoNslRouterDoc>> = nslRouterCollection;

function firestoreCol() {
  return getFirestore().collection(targetCollection);
}

/** What a Firestore document holds for a MongoDB one (no id, no bookkeeping, no undefined). */
function firestoreData(doc: MongoNslRouterDoc): Record<string, unknown> {
  return stripUndefined(fromMongo(doc));
}

function stripUndefined(v: unknown): Record<string, unknown> {
  const walk = (x: unknown): unknown => {
    if (x instanceof Date || x === null || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(walk);
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(x)) if (val !== undefined) out[k] = walk(val);
    return out;
  };
  return walk(v) as Record<string, unknown>;
}

/** Copies every MongoDB document to Firestore and deletes the Firestore ones MongoDB lacks. */
export async function fullSyncToFirestore(): Promise<{ copied: number; removed: number }> {
  const docs = await (await sourceCollection()).find({}).toArray();
  const existing = await firestoreCol().listDocuments();
  if (!docs.length && existing.length) {
    throw new Error(`MongoDB has no document and Firestore has ${existing.length}: refusing to empty Firestore`);
  }
  const ids = new Set(docs.map((d) => d._id));
  const stale = existing.filter((ref) => !ids.has(ref.id));
  const db = getFirestore();
  const writes: Array<(b: FirebaseFirestore.WriteBatch) => void> = [
    ...docs.map((d) => (b: FirebaseFirestore.WriteBatch) => { b.set(firestoreCol().doc(d._id), firestoreData(d)); }),
    ...stale.map((ref) => (b: FirebaseFirestore.WriteBatch) => { b.delete(ref); }),
  ];
  for (let i = 0; i < writes.length; i += FIRESTORE_BATCH) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + FIRESTORE_BATCH)) w(batch);
    await batch.commit();
  }
  return { copied: docs.length, removed: stale.length };
}

async function applyChange(change: ChangeStreamDocument<MongoNslRouterDoc>): Promise<void> {
  if (!("documentKey" in change) || !change.documentKey) return;
  const id = String((change.documentKey as { _id: unknown })._id);
  if (change.operationType === "delete") {
    await firestoreCol().doc(id).delete();
    return;
  }
  if (change.operationType === "insert" || change.operationType === "replace" || change.operationType === "update") {
    // updateLookup: the document as it is now; null = deleted since (its delete follows)
    const doc = change.fullDocument;
    if (doc) await firestoreCol().doc(id).set(firestoreData(doc));
    else await firestoreCol().doc(id).delete();
  }
}

function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch((e) => {
    console.error("[MongoMirror] write to Firestore failed:", e instanceof Error ? e.message : e);
  });
}

function closeStream(): void {
  const s = stream;
  stream = null;
  current = null;
  s?.removeAllListeners();
  s?.close().catch(() => undefined);
}

/** Drop the stream and start over later: the new full sync repairs what was missed. */
function restartLater(reason: string): void {
  console.error(`[MongoMirror] ${reason} - full resync in ${restartDelayMs / 1000}s`);
  closeStream();
  if (restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    void listen();
  }, restartDelayMs);
  restartDelayMs = Math.min(restartDelayMs * 2, MAX_RESTART_DELAY_MS);
}

async function listen(): Promise<void> {
  if (stream) return;
  const generation = {}; // changes of a dropped stream must not run after its restart
  current = generation;
  let s: ChangeStream<MongoNslRouterDoc>;
  try {
    s = (await sourceCollection()).watch([], { fullDocument: "updateLookup" });
  } catch (e) {
    restartLater(`change stream not opened (${e instanceof Error ? e.message : e})`);
    return;
  }
  if (current !== generation) {
    await s.close().catch(() => undefined);
    return;
  }
  stream = s;
  let synced = false;
  s.on("error", (e) => {
    if (current === generation) restartLater(`change stream stopped (${e instanceof Error ? e.message : e})`);
  });
  s.on("change", (change) => {
    enqueue(async () => {
      if (current !== generation || !synced) return;
      try {
        await applyChange(change);
      } catch (e) {
        // a change lost means drift: resync rather than carry on
        restartLater(`change not written (${e instanceof Error ? e.message : e})`);
      }
    });
  });
  // the full sync goes in the queue before any change the stream delivers
  enqueue(async () => {
    if (current !== generation) return;
    try {
      const r = await fullSyncToFirestore();
      synced = true;
      restartDelayMs = 5_000;
      console.log(`[MongoMirror] full sync: ${r.copied} documents copied to Firestore, ${r.removed} stale removed`);
    } catch (e) {
      restartLater(`full sync failed (${e instanceof Error ? e.message : e})`);
    }
  });
}

export function mongoMirrorWanted(): boolean {
  return storeIsMongo() && firebaseReady() && (process.env.FIRESTORE_MIRROR || "on").toLowerCase() !== "off";
}

/** Starts the reverse mirror when wanted (STORE=mongo, Firebase configured, FIRESTORE_MIRROR not off). */
export function startMongoMirror(): void {
  if (!storeIsMongo()) return;
  if (!firebaseReady()) {
    console.log("[MongoMirror] no Firebase: no Firestore copy of MongoDB (no way back to STORE=firestore)");
    return;
  }
  if ((process.env.FIRESTORE_MIRROR || "on").toLowerCase() === "off") {
    console.log("[MongoMirror] FIRESTORE_MIRROR=off: Firestore is not kept in sync");
    return;
  }
  console.log("[MongoMirror] copying MongoDB nsl-router to Firestore (the way back to STORE=firestore)");
  void listen();
}

export async function stopMongoMirror(): Promise<void> {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  closeStream();
  await queue;
}

/** Resolves once every change received so far is written (tests). */
export function mongoMirrorIdle(): Promise<void> {
  return queue;
}

/** Tests: mirror into another Firestore collection, from another MongoDB collection. */
export function setMongoMirrorTargets(target: string, source?: () => Promise<Collection<MongoNslRouterDoc>>): void {
  targetCollection = target;
  if (source) sourceCollection = source;
}
