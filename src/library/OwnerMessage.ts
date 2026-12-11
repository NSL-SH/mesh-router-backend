import { createHash, randomBytes } from "node:crypto";
import { base36 } from "multiformats/bases/base36";

/**
 * The owner-key protocol (epic: nsl.sh without accounts), shared by the backend
 * (services/OwnerAPI.ts) and the `nsl` CLI.
 *
 * Two levels of credential:
 *   - PROVIDER_STR = backend_url,userid,sign(userid): ACCESS. What a box holds; registers
 *     routes, certificates, guard reports… Replayable by design, revocable by key rotation.
 *   - the owner private key: ADMIN. Never stored on a server or box (24 words). Every admin
 *     request is a fresh signature over an OwnerPayload: action, server, time and a nonce,
 *     so a captured request is useless elsewhere, later or twice.
 *
 * A request is `{ payload, sig, sig2? }`: `payload` is the JSON text exactly as signed
 * (the server parses it, never re-serializes it), `sig` its Ed25519 signature (base36).
 */

export const OWNER_PROTOCOL_VERSION = 1;
/** How far a payload's `ts` may be from the server's clock. */
export const OWNER_MAX_SKEW_SECONDS = 300;
export const OWNER_MAX_PAYLOAD_BYTES = 2048;

export type OwnerAction = "claim" | "rotate" | "release";

export interface OwnerPayload {
  v: number;
  action: OwnerAction;
  /** The backend's SERVER_DOMAIN (e.g. nsl.sh): a staging signature is no good on prod. */
  server: string;
  /** Unix seconds. */
  ts: number;
  /** Random, single use. */
  nonce: string;
  /** claim: the label wanted (alice for alice.nsl.sh). */
  domain?: string;
  /** claim: the owner public key (base36), which signs the claim itself. */
  pubkey?: string;
  /** rotate / release: the owner id acted on. */
  userid?: string;
  /** rotate: the new owner public key; `sig2` is its signature over the same payload. */
  newPubkey?: string;
}

export interface OwnerRequest {
  payload: string;
  sig: string;
  sig2?: string;
}

/**
 * The owner id of a key-claimed domain: derived from the public key that claimed it and
 * kept for life (a key rotation does not change it). Multibase base36 of sha256(pubkey),
 * so it starts with "k"; 25 characters, URL- and document-id-safe.
 */
export function ownerIdFor(pubkeyBase36: string): string {
  const digest = createHash("sha256").update(base36.decode(pubkeyBase36)).digest();
  return base36.encode(digest).slice(0, 25);
}

/** The payload text to sign: keys sorted, undefined dropped, ts and nonce filled in. */
export function buildOwnerPayload(
  fields: Omit<OwnerPayload, "v" | "ts" | "nonce"> & Partial<Pick<OwnerPayload, "ts" | "nonce">>,
): string {
  const full: Record<string, unknown> = {
    v: OWNER_PROTOCOL_VERSION,
    ts: Math.floor(Date.now() / 1000),
    nonce: randomBytes(16).toString("hex"),
    ...fields,
  };
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(full).sort()) if (full[k] !== undefined) sorted[k] = full[k];
  return JSON.stringify(sorted);
}
