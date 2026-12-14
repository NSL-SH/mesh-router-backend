/**
 * mesh-cli backfill-email [--apply] [--json]
 *
 * Copy each owner's email from its Firebase account (this backend's project, looked up
 * by ownerUidOf: the stored `ownerUid`, else the id) into its nsl-router record, the
 * `email` field GET /user/email answers from. Once every record has it, the backend
 * serves the email without Firebase.
 *
 * Skipped: records that already have an email (unless the account's changed: then it
 * is rewritten), an operator's ids (`…@yundera.com`, accounts of another project),
 * key owners (claimed with the owner API: no account), records with no Firebase user
 * or a user without email (reported).
 *
 * Writes through the store (STORE): with STORE=mongo into MongoDB, and the reverse
 * mirror carries it to Firestore. Dry-run by default; `--apply` writes. Idempotent.
 */
import { getAuth } from "firebase-admin/auth";
import { initializeFb } from "../firebase/firebaseIntegration.js";
import { hasFlag } from "../cli/format.js";
import { ownerUidOf } from "../services/DomainOwner.js";
import { findAll, setMerge, type StoredDoc } from "../store/NslRouterStore.js";
import { closeMongo } from "../store/mongo.js";

export interface EmailBackfill {
  total: number;
  upToDate: number;
  toWrite: Array<{ id: string; email: string; was?: string }>;
  written: number;
  operator: string[];
  keyOwner: string[];
  noFirebaseUser: string[];
  noEmail: string[];
}

export function isOperatorId(id: string): boolean {
  return id.includes("@");
}

/** What `backfill-email` would do (and does, with apply). */
export async function backfillEmails(apply: boolean, docs?: StoredDoc[]): Promise<EmailBackfill> {
  const all = docs ?? (await findAll());
  const out: EmailBackfill = {
    total: all.length, upToDate: 0, toWrite: [], written: 0, operator: [], keyOwner: [], noFirebaseUser: [], noEmail: [],
  };
  for (const { id, data } of all) {
    if (isOperatorId(id)) { out.operator.push(id); continue; }
    if (data.claimedVia === "owner-api") { out.keyOwner.push(id); continue; }
    let email: string | undefined;
    try {
      email = (await getAuth().getUser(ownerUidOf(id, data))).email;
    } catch {
      out.noFirebaseUser.push(id);
      continue;
    }
    if (!email) { out.noEmail.push(id); continue; }
    if (data.email === email) { out.upToDate++; continue; }
    out.toWrite.push({ id, email, ...(data.email ? { was: data.email } : {}) });
    if (apply) {
      await setMerge(id, { email });
      out.written++;
    }
  }
  return out;
}

function mask(email: string): string {
  const [user, domain] = email.split("@");
  return `${user.slice(0, 2)}…@${domain}`;
}

export async function main(argv: string[]): Promise<void> {
  const apply = hasFlag(argv, "apply");
  const json = hasFlag(argv, "json");
  initializeFb();
  const out = await backfillEmails(apply);
  await closeMongo();
  if (json) {
    console.log(JSON.stringify({ ...out, toWrite: out.toWrite.map((w) => ({ ...w, email: mask(w.email), was: w.was && mask(w.was) })) }, null, 2));
    return;
  }
  for (const w of out.toWrite) console.log(`  ${apply ? "write" : "would write"} ${w.id}: ${mask(w.email)}${w.was ? ` (was ${mask(w.was)})` : ""}`);
  for (const id of out.noFirebaseUser) console.log(`  SKIP ${id}: no Firebase user`);
  for (const id of out.noEmail) console.log(`  SKIP ${id}: Firebase user without email`);
  console.log(
    `\n${out.total} record(s): ${out.upToDate} up to date, ${out.toWrite.length} ${apply ? "written" : "to write"}, ` +
    `${out.operator.length} operator, ${out.keyOwner.length} key owner, ${out.noFirebaseUser.length} without a Firebase user, ` +
    `${out.noEmail.length} without email` + (apply ? "" : " — dry-run, pass --apply to write"),
  );
}
