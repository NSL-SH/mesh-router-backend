/**
 * mesh-cli cutover-check [--json]
 *
 * Is this backend ready to run on MongoDB, with Firestore only as the way back? Checks:
 *   mongo       MongoDB reachable (MONGO_URL), its document count
 *   indexes     domainName (unique once STORE=mongo), dns.live, mail.confirmHash
 *   in-sync     Firestore and MongoDB hold the same documents (store-diff, from STORE's side)
 *   emails      every record whose Firebase account has an email carries it
 *               (backfill-email has nothing left to write): /user/email needs no Firebase
 *   way-back    with STORE=mongo, the reverse mirror is on (Firebase configured,
 *               FIRESTORE_MIRROR not off), so STORE=firestore loses nothing
 *
 * Exit code 1 when a check fails. Read-only. Needs MONGO_URL and Firebase.
 */
import { firebaseReady, initializeFbIfConfigured } from "../firebase/firebaseIntegration.js";
import { hasFlag } from "../cli/format.js";
import { closeMongo, isMongoConfigured, nslRouterCollection } from "../store/mongo.js";
import { diffCount, diffStores } from "../store/diff.js";
import { storeKind } from "../store/NslRouterStore.js";
import { backfillEmails } from "./backfill-email.js";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export async function main(argv: string[]): Promise<void> {
  const json = hasFlag(argv, "json");
  const store = storeKind();
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  initializeFbIfConfigured();
  const fb = firebaseReady();

  if (!isMongoConfigured()) {
    add("mongo", false, "MONGO_URL is not set");
  } else {
    try {
      const col = await nslRouterCollection();
      add("mongo", true, `${await col.countDocuments()} documents`);
      const names = (await col.indexes()).map((i) => i.name ?? "");
      const unique = names.includes("domainName_unique");
      const missing = ["dns.live_1", "mail.confirmHash_1"].filter((n) => !names.includes(n));
      if (!names.includes("domainName_unique") && !names.includes("domainName_1")) missing.push("domainName");
      if (store === "mongo" && !unique) missing.push("domainName_unique");
      add("indexes", !missing.length, missing.length ? `missing: ${missing.join(", ")}`
        : `domainName${unique ? " (unique)" : " (unique once STORE=mongo)"}, dns.live, mail.confirmHash`);
    } catch (e) {
      add("mongo", false, e instanceof Error ? e.message : String(e));
    }
  }

  if (!fb) {
    add("in-sync", false, "no Firebase configured: cannot compare with Firestore");
    add("emails", false, "no Firebase configured: cannot check the accounts' emails");
  } else if (checks.every((c) => c.ok)) {
    const d = await diffStores();
    const n = diffCount(d);
    add("in-sync", n === 0, n === 0 ? `Firestore ${d.firestore} = MongoDB ${d.mongo}`
      : `${d.missing.length} missing, ${d.different.length} different, ${d.extra.length} extra in the ${d.source === "mongo" ? "Firestore" : "MongoDB"} copy (mesh-cli store-diff)`);
    const e = await backfillEmails(false);
    add("emails", e.toWrite.length === 0, e.toWrite.length === 0
      ? `${e.upToDate} on record, ${e.operator.length} operator, ${e.keyOwner.length} key owner, ${e.noFirebaseUser.length + e.noEmail.length} without an account email`
      : `${e.toWrite.length} record(s) without their account email (mesh-cli backfill-email --apply)`);
  }

  if (store === "mongo") {
    const off = (process.env.FIRESTORE_MIRROR || "on").toLowerCase() === "off";
    add("way-back", fb && !off, !fb ? "no Firebase: nothing copies MongoDB to Firestore"
      : off ? "FIRESTORE_MIRROR=off: Firestore is not kept in sync" : "MongoDB → Firestore mirror on");
  }

  await closeMongo();
  const ok = checks.every((c) => c.ok);
  if (!ok) process.exitCode = 1;
  if (json) {
    console.log(JSON.stringify({ store, ok, checks }, null, 2));
    return;
  }
  console.log(`STORE=${store}`);
  const w = Math.max(...checks.map((c) => c.name.length));
  for (const c of checks) console.log(`  ${c.ok ? "OK  " : "FAIL"}  ${c.name.padEnd(w)}  ${c.detail}`);
  console.log(ok ? "\nReady." : "\nNot ready.");
}
