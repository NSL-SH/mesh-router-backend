import { MongoClient, type Collection, type Db } from "mongodb";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";

/**
 * MongoDB, home of `nsl-router`. With STORE=mongo it is the source of truth
 * (NslRouterStore.ts); otherwise it holds a mirror of the Firestore collection
 * (FirestoreMirror.ts). Off unless MONGO_URL is set: with it unset nothing connects.
 *
 *   MONGO_URL  connection string (mongodb:// or mongodb+srv://), secret
 *   MONGO_DB   database name (default: mesh-router)
 */

/** A stored document: the owner's data under its owner id (the Firestore document id). */
export interface MongoNslRouterDoc {
  _id: string;
  _mirroredAt?: Date;
  [field: string]: unknown;
}

let client: MongoClient | null = null;
let db: Db | null = null;
let connecting: Promise<Db> | null = null;

export function isMongoConfigured(): boolean {
  return !!process.env.MONGO_URL;
}

function dbName(): string {
  return process.env.MONGO_DB || "mesh-router";
}

/** The database, connected on first use. Throws when MONGO_URL is unset. */
export async function getMongoDb(): Promise<Db> {
  if (db) return db;
  if (!isMongoConfigured()) throw new Error("MONGO_URL is not configured");
  if (!connecting) {
    connecting = (async () => {
      const c = new MongoClient(process.env.MONGO_URL as string, {
        appName: "mesh-router-backend",
        serverSelectionTimeoutMS: 15_000,
      });
      try {
        await c.connect();
      } catch (e) {
        // never let the connection string reach the logs
        throw new Error(`MongoDB connection failed: ${e instanceof Error ? e.name : "error"}`);
      }
      client = c;
      db = c.db(dbName());
      await ensureIndexes(db);
      console.log(`[Mongo] connected, database ${dbName()}`);
      return db;
    })().finally(() => {
      connecting = null;
    });
  }
  return connecting;
}

export async function nslRouterCollection(): Promise<Collection<MongoNslRouterDoc>> {
  return (await getMongoDb()).collection<MongoNslRouterDoc>(NSL_ROUTER_COLLECTION);
}

/**
 * The indexes the read shapes need (NslRouterStore.ts). `domainName` is unique only
 * when MongoDB is the source of truth (STORE=mongo): while it is a mirror, a duplicate
 * in Firestore must not stop the copy. Unique over documents that hold a name only:
 * a released owner keeps its document without one.
 */
async function ensureIndexes(database: Db): Promise<void> {
  const col = database.collection(NSL_ROUTER_COLLECTION);
  // a collection not created yet has no indexes (listing them throws NamespaceNotFound)
  const existing = await col.indexes().catch(() => [] as { name?: string }[]);
  if ((process.env.STORE || "").toLowerCase() === "mongo") {
    if (existing.some((i) => i.name === "domainName_1")) await col.dropIndex("domainName_1");
    try {
      await col.createIndex(
        { domainName: 1 },
        { name: "domainName_unique", unique: true, partialFilterExpression: { domainName: { $type: "string" } } },
      );
    } catch (e) {
      // a duplicate already stored: keep serving (the availability check still guards
      // new claims), but say it loudly
      console.error(`[Mongo] unique domainName index not created: ${e instanceof Error ? e.message : e}`);
      await col.createIndex({ domainName: 1 });
    }
  } else if (!existing.some((i) => i.name === "domainName_unique")) {
    await col.createIndex({ domainName: 1 });
  }
  await col.createIndex({ "dns.live": 1 });
  await col.createIndex({ "mail.confirmHash": 1 }, { sparse: true });
}

export async function closeMongo(): Promise<void> {
  if (client) await client.close();
  client = null;
  db = null;
}
