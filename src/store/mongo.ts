import { MongoClient, type Collection, type Db } from "mongodb";
import { NSL_ROUTER_COLLECTION, type NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";

/**
 * MongoDB, the store of `nsl-router` (NslRouterStore.ts). Required: the backend does
 * not start without MONGO_URL.
 *
 *   MONGO_URL  connection string (mongodb:// or mongodb+srv://), secret
 *   MONGO_DB   database name (default: mesh-router)
 */

/** A stored document: the owner's data under its owner id. */
export interface MongoNslRouterDoc {
  _id: string;
  /** Left by the 2.x Firestore → MongoDB mirror on the documents it copied; never read. */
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

/** A stored document → its data (without the id and bookkeeping fields). */
export function fromMongo(doc: MongoNslRouterDoc): NSLRouterData {
  const { _id, _mirroredAt, ...data } = doc;
  void _id;
  void _mirroredAt;
  return data as unknown as NSLRouterData;
}

/**
 * The indexes the read shapes need (NslRouterStore.ts). `domainName` is unique over the
 * documents that hold a name: a released owner keeps its document without one.
 */
async function ensureIndexes(database: Db): Promise<void> {
  const col = database.collection(NSL_ROUTER_COLLECTION);
  // a collection not created yet has no indexes (listing them throws NamespaceNotFound)
  const existing = await col.indexes().catch(() => [] as { name?: string }[]);
  // the plain index of a database that was a 2.x mirror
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
  await col.createIndex({ "dns.live": 1 });
  await col.createIndex({ "mail.confirmHash": 1 }, { sparse: true });
  await col.createIndex({ publicKey: 1 }, { sparse: true });
}

export async function closeMongo(): Promise<void> {
  if (client) await client.close();
  client = null;
  db = null;
}
