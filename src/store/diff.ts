import { getFirestore } from "firebase-admin/firestore";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { nslRouterCollection } from "./mongo.js";
import { canonical, toMongo } from "./convert.js";
import { fullSyncToFirestore } from "./MongoMirror.js";
import { storeKind, type StoreKind } from "./NslRouterStore.js";

/**
 * Firestore `nsl-router` against MongoDB, from the side of the source of truth (STORE):
 *   missing    in the source, not in the copy
 *   different  in both, with different data (Timestamps and Dates compared as ISO strings)
 *   extra      in the copy, not in the source
 * Needs Firebase initialized and MONGO_URL.
 */
export interface StoreDiff {
  source: StoreKind;
  firestore: number;
  mongo: number;
  missing: string[];
  different: string[];
  extra: string[];
}

async function readBoth(): Promise<{ fsDocs: Map<string, Record<string, unknown>>; mongoDocs: Map<string, Record<string, unknown>> }> {
  const fsDocs = new Map<string, Record<string, unknown>>();
  for (const d of (await getFirestore().collection(NSL_ROUTER_COLLECTION).get()).docs) fsDocs.set(d.id, d.data());
  const mongoDocs = new Map<string, Record<string, unknown>>();
  for (const d of await (await nslRouterCollection()).find({}).toArray()) mongoDocs.set(d._id, d);
  return { fsDocs, mongoDocs };
}

export async function diffStores(): Promise<StoreDiff> {
  const source = storeKind();
  const { fsDocs, mongoDocs } = await readBoth();
  const [src, copy] = source === "mongo" ? [mongoDocs, fsDocs] : [fsDocs, mongoDocs];
  const missing: string[] = [];
  const different: string[] = [];
  const extra: string[] = [];
  for (const [id, data] of src) {
    const c = copy.get(id);
    if (!c) missing.push(id);
    else if (canonical(data) !== canonical(c)) different.push(id);
  }
  for (const id of copy.keys()) if (!src.has(id)) extra.push(id);
  return { source, firestore: fsDocs.size, mongo: mongoDocs.size, missing, different, extra };
}

export function diffCount(d: StoreDiff): number {
  return d.missing.length + d.different.length + d.extra.length;
}

/**
 * Makes the copy match the source of truth: with STORE=firestore MongoDB is rewritten
 * from Firestore (the documents that differ), with STORE=mongo Firestore from MongoDB
 * (a full sync, as the reverse mirror's). Returns the number of documents written or removed.
 */
export async function repairCopy(d: StoreDiff): Promise<number> {
  if (d.source === "mongo") {
    const r = await fullSyncToFirestore();
    return r.copied + r.removed;
  }
  const col = await nslRouterCollection();
  const fs = getFirestore().collection(NSL_ROUTER_COLLECTION);
  let n = 0;
  for (const id of [...d.missing, ...d.different]) {
    const snap = await fs.doc(id).get();
    if (!snap.exists) continue;
    await col.replaceOne({ _id: id }, toMongo(id, snap.data() as Record<string, unknown>), { upsert: true });
    n++;
  }
  if (d.extra.length) n += (await col.deleteMany({ _id: { $in: d.extra } })).deletedCount;
  return n;
}
