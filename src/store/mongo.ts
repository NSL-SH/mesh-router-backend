import { MongoClient, type Collection, type Db } from "mongodb";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";

/**
 * MongoDB, the future home of `nsl-router` (epic: nsl.sh without accounts).
 *
 * For now it only holds a mirror of the Firestore collection (FirestoreMirror.ts),
 * and Firestore stays the source of truth. Off unless MONGO_URL is set: with it unset
 * nothing connects and the backend behaves exactly as before.
 *
 *   MONGO_URL  connection string (mongodb:// or mongodb+srv://), secret
 *   MONGO_DB   database name (default: mesh-router)
 */

/** A mirrored document: the Firestore data under the Firestore document id. */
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
 * The indexes the read shapes need (NslRouterStore.ts). `domainName` is not unique
 * yet: while this is a mirror, a duplicate in Firestore must not stop the copy.
 * It becomes unique when MongoDB becomes the source of truth.
 */
async function ensureIndexes(database: Db): Promise<void> {
  const col = database.collection(NSL_ROUTER_COLLECTION);
  await col.createIndex({ domainName: 1 });
  await col.createIndex({ "dns.live": 1 });
  await col.createIndex({ "mail.confirmHash": 1 }, { sparse: true });
}

export async function closeMongo(): Promise<void> {
  if (client) await client.close();
  client = null;
  db = null;
}
