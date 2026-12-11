import { getFirestore } from "firebase-admin/firestore";
import { NSL_ROUTER_COLLECTION, type NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { nslRouterCollection } from "./mongo.js";
import { fromMongo } from "./convert.js";

/**
 * The read side of `nsl-router`, one function per query the backend makes.
 *
 * STORE_READ selects where reads go:
 *   firestore (default)  Firestore, as always
 *   mongo                the MongoDB mirror (FirestoreMirror.ts) - for testing the switch.
 *                        Writes still go to Firestore, so a read right after a write may
 *                        see the old value for the moment the mirror takes.
 *
 * Writes are not here: they stay on Firestore until MongoDB becomes the source of truth.
 */

export interface StoredDoc {
  id: string;
  data: NSLRouterData;
}

export function readsFromMongo(): boolean {
  return process.env.STORE_READ === "mongo";
}

function firestoreCol() {
  return getFirestore().collection(NSL_ROUTER_COLLECTION);
}

/** One document by owner id. */
export async function findById(id: string): Promise<NSLRouterData | null> {
  if (readsFromMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ _id: id });
    return doc ? fromMongo(doc) : null;
  }
  const snap = await firestoreCol().doc(id).get();
  return snap.exists ? (snap.data() as NSLRouterData) : null;
}

/** The (first) document holding a domain name. */
export async function findByDomainName(domainName: string): Promise<StoredDoc | null> {
  if (readsFromMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ domainName });
    return doc ? { id: doc._id, data: fromMongo(doc) } : null;
  }
  const snap = await firestoreCol().where("domainName", "==", domainName).get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, data: snap.docs[0].data() as NSLRouterData };
}

/** Every document. */
export async function findAll(): Promise<StoredDoc[]> {
  if (readsFromMongo()) {
    const docs = await (await nslRouterCollection()).find({}).toArray();
    return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
  }
  const snap = await firestoreCol().get();
  return snap.docs.map((d) => ({ id: d.id, data: d.data() as NSLRouterData }));
}

/** Documents whose user zone is live (DnsZones.ts scope). */
export async function findDnsLive(): Promise<StoredDoc[]> {
  if (readsFromMongo()) {
    const docs = await (await nslRouterCollection()).find({ "dns.live": true }).toArray();
    return docs.map((d) => ({ id: d._id, data: fromMongo(d) }));
  }
  const snap = await firestoreCol().where("dns.live", "==", true).get();
  return snap.docs.map((d) => ({ id: d.id, data: d.data() as NSLRouterData }));
}

/** The document with a pending mail-forward confirmation hash (UserMail.ts). */
export async function findByMailConfirmHash(hash: string): Promise<StoredDoc | null> {
  if (readsFromMongo()) {
    const doc = await (await nslRouterCollection()).findOne({ "mail.confirmHash": hash });
    return doc ? { id: doc._id, data: fromMongo(doc) } : null;
  }
  const snap = await firestoreCol().where("mail.confirmHash", "==", hash).limit(1).get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, data: snap.docs[0].data() as NSLRouterData };
}
