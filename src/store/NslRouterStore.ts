import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { NSL_ROUTER_COLLECTION, type NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { isMongoConfigured, nslRouterCollection } from "./mongo.js";
import { fromMongo } from "./convert.js";

/**
 * Every read and write of `nsl-router`, one function per operation the backend makes.
 *
 * STORE selects the source of truth:
 *   firestore (default)  Firestore, as always; with MONGO_URL set, FirestoreMirror.ts keeps
 *                        a MongoDB copy of it
 *   mongo                MongoDB: reads and writes go there, the mirror does not run and
 *                        Firestore is no longer touched. Needs MONGO_URL.
 *
 * Writes keep Firestore's semantics on both sides: `setMerge` merges nested objects
 * field by field and creates the document, `updateFields` takes dotted paths and fails
 * on a missing document, `DELETE_FIELD` removes a field.
 */

export interface StoredDoc {
  id: string;
  data: NSLRouterData;
}

export type StoreKind = "firestore" | "mongo";

export function storeKind(): StoreKind {
  const v = (process.env.STORE || "firestore").toLowerCase();
  if (v !== "firestore" && v !== "mongo") throw new Error(`STORE must be firestore or mongo (got '${v}')`);
  return v;
}

export function storeIsMongo(): boolean {
  return storeKind() === "mongo";
}

/** Throws when STORE=mongo cannot work (no MONGO_URL). Called once at startup. */
export function checkStoreConfig(): StoreKind {
  const kind = storeKind();
  if (kind === "mongo" && !isMongoConfigured()) throw new Error("STORE=mongo needs MONGO_URL");
  return kind;
}

/** Removes the field it is assigned to (Firestore's FieldValue.delete()). */
export const DELETE_FIELD: unique symbol = Symbol("nsl-router:delete-field");
type FieldWrite = unknown | typeof DELETE_FIELD;

/** The error a write raises when the name it sets is held by another document. */
export class DomainNameTakenError extends Error {
  constructor() {
    super("Domain name is already in use.");
  }
}

function firestoreCol() {
  return getFirestore().collection(NSL_ROUTER_COLLECTION);
}

// ---- reads ---------------------------------------------------------------------

/** One document by owner id. */
export async function findById(id: string): Promise<NSLRouterData | null> {
  if (storeIsMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ _id: id });
    return doc ? fromMongo(doc) : null;
  }
  const snap = await firestoreCol().doc(id).get();
  return snap.exists ? (snap.data() as NSLRouterData) : null;
}

/** The (first) document holding a domain name. */
export async function findByDomainName(domainName: string): Promise<StoredDoc | null> {
  if (storeIsMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ domainName });
    return doc ? { id: doc._id, data: fromMongo(doc) } : null;
  }
  const snap = await firestoreCol().where("domainName", "==", domainName).get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, data: snap.docs[0].data() as NSLRouterData };
}

/** Every document. */
export async function findAll(): Promise<StoredDoc[]> {
  if (storeIsMongo()) {
    const docs = await (await nslRouterCollection()).find({}).toArray();
    return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
  }
  const snap = await firestoreCol().get();
  return snap.docs.map((d) => ({ id: d.id, data: d.data() as NSLRouterData }));
}

/** Documents whose user zone is live (DnsZones.ts scope). */
export async function findDnsLive(): Promise<StoredDoc[]> {
  if (storeIsMongo()) {
    const docs = await (await nslRouterCollection()).find({ "dns.live": true }).toArray();
    return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
  }
  const snap = await firestoreCol().where("dns.live", "==", true).get();
  return snap.docs.map((d) => ({ id: d.id, data: d.data() as NSLRouterData }));
}

/** The document with a pending mail-forward confirmation hash (UserMail.ts). */
export async function findByMailConfirmHash(hash: string): Promise<StoredDoc | null> {
  if (storeIsMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ "mail.confirmHash": hash });
    return doc ? { id: doc._id, data: fromMongo(doc) } : null;
  }
  const snap = await firestoreCol().where("mail.confirmHash", "==", hash).limit(1).get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, data: snap.docs[0].data() as NSLRouterData };
}

// ---- writes --------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date)
    && Object.getPrototypeOf(v) === Object.prototype;
}

function toFirestoreValue(v: FieldWrite): unknown {
  if (v === DELETE_FIELD) return FieldValue.delete();
  if (isPlainObject(v)) {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toFirestoreValue(x)]));
  }
  return v;
}

/** `{ $set, $unset }` from dotted-path fields. */
function mongoUpdate(fields: Record<string, FieldWrite>): { $set?: Record<string, unknown>; $unset?: Record<string, ""> } {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ""> = {};
  for (const [path, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (v === DELETE_FIELD) $unset[path] = "";
    else $set[path] = v;
  }
  return { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) };
}

/** Nested plain objects → dotted paths (Firestore's set-with-merge merges them field by field). */
function flatten(data: Record<string, FieldWrite>, prefix = "", out: Record<string, FieldWrite> = {}): Record<string, FieldWrite> {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const path = prefix + k;
    if (isPlainObject(v) && Object.keys(v).length) flatten(v as Record<string, FieldWrite>, `${path}.`, out);
    else out[path] = v;
  }
  return out;
}

function isDuplicateKey(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === 11000;
}

/** Firestore `set(data, { merge: true })`: creates the document or merges into it. */
export async function setMerge(id: string, data: object): Promise<void> {
  if (storeIsMongo()) {
    const update = mongoUpdate(flatten(data as Record<string, FieldWrite>));
    if (!update.$set && !update.$unset) return;
    try {
      await (await nslRouterCollection()).updateOne({ _id: id }, update, { upsert: true });
    } catch (e) {
      if (isDuplicateKey(e)) throw new DomainNameTakenError();
      throw e;
    }
    return;
  }
  await firestoreCol().doc(id).set(toFirestoreValue(data) as Record<string, unknown>, { merge: true });
}

/** Firestore `update(fields)`: dotted paths, fails when the document does not exist. */
export async function updateFields(id: string, fields: Record<string, FieldWrite>): Promise<void> {
  if (storeIsMongo()) {
    const update = mongoUpdate(fields);
    const col = await nslRouterCollection();
    if (!update.$set && !update.$unset) {
      if (!(await col.countDocuments({ _id: id }, { limit: 1 }))) throw new Error(`No document to update: ${id}`);
      return;
    }
    let matched: number;
    try {
      matched = (await col.updateOne({ _id: id }, update)).matchedCount;
    } catch (e) {
      if (isDuplicateKey(e)) throw new DomainNameTakenError();
      throw e;
    }
    if (!matched) throw new Error(`No document to update: ${id}`);
    return;
  }
  const converted = Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === DELETE_FIELD ? FieldValue.delete() : v]),
  );
  await firestoreCol().doc(id).update(converted);
}

/** Deletes a document (no error when it does not exist). */
export async function removeDoc(id: string): Promise<void> {
  if (storeIsMongo()) {
    await (await nslRouterCollection()).deleteOne({ _id: id });
    return;
  }
  await firestoreCol().doc(id).delete();
}
