/**
 * mesh-cli store-diff [--repair] [--json]
 *
 * Compares Firestore `nsl-router` and MongoDB document by document, from the side of
 * the source of truth (STORE): with STORE=firestore MongoDB is the copy
 * (store/FirestoreMirror.ts), with STORE=mongo Firestore is (store/MongoMirror.ts, the
 * way back). Reports:
 *   missing    in the source, not in the copy
 *   different  in both, with different data (Timestamps compared as ISO strings)
 *   extra      in the copy, not in the source
 *
 * `--repair` makes the copy match the source; never the other way. Read-only otherwise.
 * Exit code 1 when a difference is left (none found, or repaired = 0).
 * Needs MONGO_URL and Firebase. Reads the whole collection once on each side.
 */
import { initializeFb } from "../firebase/firebaseIntegration.js";
import { hasFlag } from "../cli/format.js";
import { closeMongo, isMongoConfigured } from "../store/mongo.js";
import { diffCount, diffStores, repairCopy } from "../store/diff.js";

export async function main(argv: string[]): Promise<void> {
  const repair = hasFlag(argv, "repair");
  const json = hasFlag(argv, "json");
  if (!isMongoConfigured()) {
    console.error("store-diff: MONGO_URL is not set");
    process.exitCode = 1;
    return;
  }
  initializeFb();

  const d = await diffStores();
  const total = diffCount(d);
  const repaired = repair && total ? await repairCopy(d) : 0;
  await closeMongo();
  if (total && !repair) process.exitCode = 1;

  const copy = d.source === "mongo" ? "firestore" : "mongo";
  if (json) {
    console.log(JSON.stringify({ ...d, copy, repaired }, null, 2));
    return;
  }
  for (const id of d.missing) console.log(`  missing    ${id}`);
  for (const id of d.different) console.log(`  different  ${id}`);
  for (const id of d.extra) console.log(`  extra      ${id}`);
  console.log(
    `\nSource ${d.source} (copy: ${copy}). Firestore ${d.firestore}, MongoDB ${d.mongo}: ${d.missing.length} missing, ` +
    `${d.different.length} different, ${d.extra.length} extra` +
    (repair ? ` — ${repaired} repaired` : total ? ` — pass --repair to make ${copy} match` : " — in sync"),
  );
}
