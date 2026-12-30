import type { Filter } from "mongodb";
import { nslRouterCollection, type MongoNslRouterDoc } from "./mongo.js";

/**
 * Dead data of `nsl-router` (mesh-cli purge): what 2.x left behind and nothing reads.
 */

/** Records with neither a name nor a key: released before 3.4.0, they can authenticate nothing. */
const DEAD_RECORD: Filter<MongoNslRouterDoc> = {
  domainName: { $in: [null, ""] },
  publicKey: { $in: [null, ""] },
};

/** Field → the documents it can be removed from. */
const DEAD_FIELDS: Record<string, Filter<MongoNslRouterDoc>> = {
  _mirroredAt: { _mirroredAt: { $exists: true } },
  serverDomain: { serverDomain: { $exists: true } },
  // only where it repeats the id: another value would be information
  ownerUid: { ownerUid: { $exists: true }, $expr: { $eq: ["$ownerUid", "$_id"] } },
};

export interface PurgeReport {
  total: number;
  records: number;
  recordIds: string[];
  fields: Record<string, number>;
  /** Documents whose `ownerUid` differs from their id: left alone. */
  ownerUidKept: number;
}

/** What purge() would remove. Field counts leave out the records that go entirely. */
export async function previewPurge(): Promise<PurgeReport> {
  const col = await nslRouterCollection();
  const recordIds = (await col.find(DEAD_RECORD, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
  const fields: Record<string, number> = {};
  for (const [field, filter] of Object.entries(DEAD_FIELDS)) {
    fields[field] = await col.countDocuments({ $and: [filter, { $nor: [DEAD_RECORD] }] });
  }
  return {
    total: await col.countDocuments({}),
    records: recordIds.length,
    recordIds,
    fields,
    ownerUidKept: await col.countDocuments({ ownerUid: { $exists: true }, $expr: { $ne: ["$ownerUid", "$_id"] } }),
  };
}

/** Removes it. Idempotent; the filters are evaluated again by each write. */
export async function purge(): Promise<PurgeReport> {
  const report = await previewPurge();
  const col = await nslRouterCollection();
  report.records = (await col.deleteMany(DEAD_RECORD)).deletedCount;
  for (const [field, filter] of Object.entries(DEAD_FIELDS)) {
    report.fields[field] = (await col.updateMany(filter, { $unset: { [field]: "" } })).modifiedCount;
  }
  return report;
}
