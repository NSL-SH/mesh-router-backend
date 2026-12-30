/**
 * mesh-cli purge [--apply] [--json]
 *
 * Removes from MongoDB the data nothing reads (store/purge.ts): fields left by 2.x, and
 * records with neither a name nor a key. Dry-run by default; `--apply` deletes, for good.
 */
import { hasFlag } from "../cli/format.js";
import { previewPurge, purge } from "../store/purge.js";
import { closeMongo } from "../store/mongo.js";

export async function main(argv: string[]): Promise<void> {
  const apply = hasFlag(argv, "apply");
  try {
    const r = apply ? await purge() : await previewPurge();
    if (hasFlag(argv, "json")) {
      console.log(JSON.stringify({ applied: apply, ...r }, null, 2));
      return;
    }
    const verb = apply ? "removed" : "would remove";
    console.log(`  records in the store      ${r.total}${apply ? " (before)" : ""}`);
    console.log(`  ${verb} records without a name or key: ${r.records}`);
    for (const id of r.recordIds) console.log(`    ${id}`);
    for (const [field, n] of Object.entries(r.fields)) console.log(`  ${verb} field ${field}: ${n}`);
    if (r.ownerUidKept) console.log(`  ownerUid kept (differs from the id): ${r.ownerUidKept}`);
    if (!apply) console.log("\ndry-run, pass --apply to remove");
  } finally {
    await closeMongo();
  }
}
