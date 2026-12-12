import { getFirestore, type QuerySnapshot } from "firebase-admin/firestore";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { isMongoConfigured, nslRouterCollection } from "./mongo.js";
import { toMongo } from "./convert.js";
import { storeIsMongo } from "./NslRouterStore.js";

/**
 * Keeps a MongoDB copy of the Firestore `nsl-router` collection.
 *
 * One Firestore listener, not a second write in each code path: it sees every writer
 * of the collection, the backend and also the mesh-dashboard's direct Firestore writes
 * (react-admin-firebase) and console edits. Firestore stays the source of truth.
 *
 * - The listener's first snapshot is the backfill: every document is upserted, and a
 *   MongoDB document whose id is not in it is deleted (it was deleted while we were down).
 * - Then each change: added/modified = replace the whole document (removed fields go
 *   too), removed = delete.
 * - Changes are applied one at a time, in order, and never touch a request. Any failure
 *   (MongoDB unreachable at start, a change not written, the listener dropped) restarts
 *   the listener with a backoff, and its first snapshot resyncs everything.
 *
 * Off unless MONGO_URL is set, and off with STORE=mongo: MongoDB is then the source of
 * truth and copying Firestore over it would undo its writes.
 */

let unsubscribe: (() => void) | null = null;
let current: object | null = null;
let queue: Promise<void> = Promise.resolve();
let restartDelayMs = 5_000;
const MAX_RESTART_DELAY_MS = 5 * 60_000;

function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch((e) => {
    console.error("[StoreMirror] write to MongoDB failed:", e instanceof Error ? e.message : e);
  });
}

async function applyInitial(snap: QuerySnapshot): Promise<void> {
  const col = await nslRouterCollection();
  const now = new Date();
  const ids = snap.docs.map((d) => d.id);
  if (snap.docs.length) {
    await col.bulkWrite(
      snap.docs.map((d) => ({
        replaceOne: { filter: { _id: d.id }, replacement: toMongo(d.id, d.data(), now), upsert: true },
      })),
      { ordered: false },
    );
  }
  const stale = await col.deleteMany({ _id: { $nin: ids } });
  console.log(`[StoreMirror] full sync: ${ids.length} documents copied, ${stale.deletedCount} stale removed`);
}

async function applyChanges(snap: QuerySnapshot): Promise<void> {
  const col = await nslRouterCollection();
  for (const change of snap.docChanges()) {
    const id = change.doc.id;
    if (change.type === "removed") {
      await col.deleteOne({ _id: id });
    } else {
      await col.replaceOne({ _id: id }, toMongo(id, change.doc.data()), { upsert: true });
    }
  }
}

/** Drop the listener and start a new one later: its first snapshot is a full resync. */
function restartLater(reason: string): void {
  console.error(`[StoreMirror] ${reason} - full resync in ${restartDelayMs / 1000}s`);
  unsubscribe?.();
  unsubscribe = null;
  setTimeout(listen, restartDelayMs);
  restartDelayMs = Math.min(restartDelayMs * 2, MAX_RESTART_DELAY_MS);
}

function listen(): void {
  if (unsubscribe) return;
  let first = true;
  let synced = false;
  const generation = {}; // changes of a dropped listener must not run after its restart
  current = generation;
  unsubscribe = getFirestore().collection(NSL_ROUTER_COLLECTION).onSnapshot(
    (snap) => {
      const initial = first;
      first = false;
      enqueue(async () => {
        if (current !== generation) return;
        if (initial) {
          try {
            await applyInitial(snap);
          } catch (e) {
            // MongoDB unreachable at start: without a full sync the copy would stay
            // incomplete, so start over instead of applying the changes that follow
            restartLater(`full sync failed (${e instanceof Error ? e.message : e})`);
            return;
          }
          synced = true;
          restartDelayMs = 5_000;
        } else if (synced) {
          try {
            await applyChanges(snap);
          } catch (e) {
            // a change lost means drift: resync rather than carry on
            restartLater(`change not written (${e instanceof Error ? e.message : e})`);
          }
        }
      });
    },
    (err) => restartLater(`Firestore listener stopped (${err.message})`),
  );
}

/** Starts the mirror (no-op without MONGO_URL). Call after Firebase is initialized. */
export function startStoreMirror(): void {
  if (!isMongoConfigured()) {
    console.log("[StoreMirror] MONGO_URL not set: no MongoDB mirror");
    return;
  }
  if (storeIsMongo()) {
    console.log("[StoreMirror] STORE=mongo: MongoDB is the source of truth, no mirror");
    return;
  }
  if (unsubscribe) return;
  listen();
  console.log("[StoreMirror] mirroring Firestore nsl-router to MongoDB");
}

export function stopStoreMirror(): void {
  unsubscribe?.();
  unsubscribe = null;
  current = null;
}

/** Resolves once every change received so far is written (tests). */
export function mirrorIdle(): Promise<void> {
  return queue;
}
