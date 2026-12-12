/**
 * mesh-cli store-diff [--repair] [--json]
 *
 * Compares the Firestore `nsl-router` collection (source of truth) with its MongoDB
 * mirror (store/FirestoreMirror.ts) document by document, and reports:
 *   missing    in Firestore, not in MongoDB
 *   extra      in MongoDB, not in Firestore
 *   different  in both, with different data (Timestamps compared as ISO strings)
 *
 * `--repair` makes MongoDB match: copies missing/different, deletes extra. Read-only
 * otherwise. Exit code 1 when a difference is left (none found, or repaired = 0).
 * Needs MONGO_URL. Reads the whole collection once on each side.
 *
 * With STORE=mongo MongoDB is the source of truth: the diff still reports (what the
 * Firestore side last had), but --repair is refused, it would undo MongoDB's writes.
 */
import { getFirestore } from "firebase-admin/firestore";
import { initializeFb } from "../firebase/firebaseIntegration.js";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { hasFlag } from "../cli/format.js";
import { closeMongo, isMongoConfigured, nslRouterCollection } from "../store/mongo.js";
import { canonical, toMongo } from "../store/convert.js";
import { storeIsMongo } from "../store/NslRouterStore.js";

export async function main(argv: string[]): Promise<void> {
  const repair = hasFlag(argv, "repair");
  const json = hasFlag(argv, "json");
  if (!isMongoConfigured()) {
    console.error("store-diff: MONGO_URL is not set");
    process.exitCode = 1;
    return;
  }
  if (repair && storeIsMongo()) {
    console.error("store-diff: STORE=mongo, MongoDB is the source of truth: --repair would overwrite it with Firestore");
    process.exitCode = 1;
    return;
  }
  initializeFb();

  const fsDocs = new Map<string, Record<string, unknown>>();
  for (const d of (await getFirestore().collection(NSL_ROUTER_COLLECTION).get()).docs) fsDocs.set(d.id, d.data());

  const col = await nslRouterCollection();
  const mongoDocs = new Map<string, Record<string, unknown>>();
  for (const d of await col.find({}).toArray()) mongoDocs.set(d._id, d);

  const missing: string[] = [];
  const different: string[] = [];
  const extra: string[] = [];
  for (const [id, data] of fsDocs) {
    const m = mongoDocs.get(id);
    if (!m) missing.push(id);
    else if (canonical(data) !== canonical(m)) different.push(id);
  }
  for (const id of mongoDocs.keys()) if (!fsDocs.has(id)) extra.push(id);

  let repaired = 0;
  if (repair) {
    for (const id of [...missing, ...different]) {
      await col.replaceOne({ _id: id }, toMongo(id, fsDocs.get(id) as Record<string, unknown>), { upsert: true });
      repaired++;
    }
    if (extra.length) repaired += (await col.deleteMany({ _id: { $in: extra } })).deletedCount;
  }
  await closeMongo();

  const total = missing.length + different.length + extra.length;
  if (total && !repair) process.exitCode = 1;

  if (json) {
    console.log(JSON.stringify({ firestore: fsDocs.size, mongo: mongoDocs.size, missing, different, extra, repaired }, null, 2));
    return;
  }
  for (const id of missing) console.log(`  missing    ${id}`);
  for (const id of different) console.log(`  different  ${id}`);
  for (const id of extra) console.log(`  extra      ${id}`);
  console.log(
    `\nFirestore ${fsDocs.size}, MongoDB ${mongoDocs.size}: ${missing.length} missing, ${different.length} different, ` +
    `${extra.length} extra` + (repair ? ` — ${repaired} repaired` : total ? " — pass --repair to fix" : " — in sync"),
  );
}
