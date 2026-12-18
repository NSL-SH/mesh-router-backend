/**
 * Who owns an `nsl-router/<ownerId>` document.
 *
 * The document id is an opaque owner id: whatever the caller authenticated as. Kinds:
 *
 * - **A key owner** (OwnerAPI.ts): a random id given at the claim (`GET /owner/v1/key/:pubkey`
 *   finds it from the key).
 * - **A mesh-dashboard account** (up to 2.x): the id is a uid of the Firebase project
 *   this backend used then.
 * - **An operator's id**, sent with the service key (Yundera's orchestrator:
 *   `<uid>@yundera.com`). The operator provides the email to its boxes itself (they run
 *   `EMAIL_SYNC=false`).
 *
 * `ownerUid` is the uid of the owning dashboard account, written by Firebase sign-in up
 * to 2.x. Nothing writes it since 3.0.0; it is kept on the records that have it, and
 * other code (usage reports) still keys the person by it.
 */

/** The owning person's uid: the stored `ownerUid`, else the id itself. */
export function ownerUidOf(ownerId: string, data?: { ownerUid?: string } | null): string {
  const stored = data?.ownerUid;
  return typeof stored === "string" && stored ? stored : ownerId;
}
