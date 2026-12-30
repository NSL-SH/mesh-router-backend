import type { NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { fromMongo, isMongoConfigured, nslRouterCollection } from "./mongo.js";

/**
 * Every read and write of `nsl-router`, one function per operation the backend makes.
 *
 * MongoDB is the only store (MONGO_URL, MONGO_DB). Up to 2.x Firestore could be the
 * store too (STORE=firestore); 3.0.0 removed it with the rest of Firebase.
 *
 * Write semantics: `setMerge` merges nested objects field by field and creates the
 * document, `updateFields` takes dotted paths and fails on a missing document,
 * `DELETE_FIELD` removes a field.
 */

export interface StoredDoc {
  id: string;
  data: NSLRouterData;
}

/**
 * Throws when the store cannot work: no MONGO_URL, or a STORE left over from 2.x that
 * asks for Firestore (a silent start on MongoDB would serve an empty or stale registry).
 * Called once at startup.
 */
export function checkStoreConfig(): void {
  const store = (process.env.STORE || "mongo").toLowerCase();
  if (store !== "mongo") {
    throw new Error(`STORE=${process.env.STORE}: Firestore is no longer supported since 3.0.0, MongoDB is the only store (remove STORE)`);
  }
  if (!isMongoConfigured()) throw new Error("MONGO_URL is required: MongoDB is the store of nsl-router");
}

/** Removes the field it is assigned to. */
export const DELETE_FIELD: unique symbol = Symbol("nsl-router:delete-field");
type FieldWrite = unknown | typeof DELETE_FIELD;

/** The error a write raises when the name it sets is held by another document. */
export class DomainNameTakenError extends Error {
  constructor() {
    super("Domain name is already in use.");
  }
}

// ---- reads ---------------------------------------------------------------------

/** One document by owner id. */
export async function findById(id: string): Promise<NSLRouterData | null> {
  const doc = await (await nslRouterCollection()).findOne({ _id: id });
  return doc ? fromMongo(doc) : null;
}

/** The (first) document holding a domain name. */
export async function findByDomainName(domainName: string): Promise<StoredDoc | null> {
  // $type: the unique index is partial (documents that hold a name), and MongoDB only uses a
  // partial index when the query repeats its condition; without it this scans the collection
  const doc = await (await nslRouterCollection()).findOne({ domainName: { $eq: domainName, $type: "string" } });
  return doc ? { id: doc._id, data: fromMongo(doc) } : null;
}

/** The documents whose stored owner key is `publicKey` (OwnerAPI.ts: one per key-claimed domain). */
export async function findByPublicKey(publicKey: string): Promise<StoredDoc[]> {
  const docs = await (await nslRouterCollection()).find({ publicKey }).toArray();
  return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
}

/** Every document. */
export async function findAll(): Promise<StoredDoc[]> {
  const docs = await (await nslRouterCollection()).find({}).toArray();
  return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
}

/** Documents whose user zone is live (DnsZones.ts scope). */
export async function findDnsLive(): Promise<StoredDoc[]> {
  const docs = await (await nslRouterCollection()).find({ "dns.live": true }).toArray();
  return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
}

/** The document with a pending mail-forward confirmation hash (UserMail.ts). */
export async function findByMailConfirmHash(hash: string): Promise<StoredDoc | null> {
  const doc = await (await nslRouterCollection()).findOne({ "mail.confirmHash": hash });
  return doc ? { id: doc._id, data: fromMongo(doc) } : null;
}

// ---- writes --------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date)
    && Object.getPrototypeOf(v) === Object.prototype;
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

/** Nested plain objects → dotted paths, so a merge goes field by field. */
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

/** Creates the document or merges into it (nested objects field by field). */
export async function setMerge(id: string, data: object): Promise<void> {
  const update = mongoUpdate(flatten(data as Record<string, FieldWrite>));
  if (!update.$set && !update.$unset) return;
  try {
    await (await nslRouterCollection()).updateOne({ _id: id }, update, { upsert: true });
  } catch (e) {
    if (isDuplicateKey(e)) throw new DomainNameTakenError();
    throw e;
  }
}

/** Dotted-path update; fails when the document does not exist. */
export async function updateFields(id: string, fields: Record<string, FieldWrite>): Promise<void> {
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
}

/**
 * Deletes a document only while it still holds `domainName` and its box has not registered
 * since `lastRouteRegistration` was read (undefined = never). False when it changed meanwhile.
 */
export async function removeIfUnchanged(id: string, domainName: string, lastRouteRegistration: string | undefined): Promise<boolean> {
  const r = await (await nslRouterCollection()).deleteOne({
    _id: id, domainName, lastRouteRegistration: lastRouteRegistration ?? null, // null matches an absent field
  });
  return r.deletedCount === 1;
}

/** Deletes a document (no error when it does not exist). */
export async function removeDoc(id: string): Promise<void> {
  await (await nslRouterCollection()).deleteOne({ _id: id });
}
