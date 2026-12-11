import express, { type Request, type Response } from "express";
import { verifySignature } from "../library/KeyLib.js";
import {
  OWNER_MAX_PAYLOAD_BYTES, OWNER_MAX_SKEW_SECONDS, OWNER_PROTOCOL_VERSION,
  ownerIdFor, type OwnerAction, type OwnerPayload, type OwnerRequest,
} from "../library/OwnerMessage.js";
import { getServerDomain } from "../configuration/config.js";
import { getRedisClient } from "../redis/redisClient.js";
import { checkDomainAvailability, clearDomainAssignment, getUserDomain, updateUserDomain } from "./Domain.js";
import { deleteRoutes } from "./Routes.js";
import { logDomainAssigned } from "./DomainLogger.js";

/**
 * Owner API: admin actions signed by the owner private key (library/OwnerMessage.ts).
 *
 *   POST /owner/v1/claim    a new owner takes a free name; signed by the key it registers
 *   POST /owner/v1/rotate   new owner key; signed by the current key (sig) and the new one (sig2)
 *   POST /owner/v1/release  give the name up; signed by the current key
 *
 * rotate and release work for every owner, including the dashboard's (the key stored for
 * the userid signs). A PROVIDER_STR (a signature over the bare userid) is never accepted:
 * it is not a payload. Writes go to Firestore like every other write, so the MongoDB
 * mirror carries them. Additive: no existing endpoint changes.
 */

class OwnerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const NONCE_TTL_SECONDS = 2 * OWNER_MAX_SKEW_SECONDS;

async function safeVerify(pubkey: string, sig: string, message: string): Promise<boolean> {
  try {
    return await verifySignature(pubkey, sig, message);
  } catch {
    return false; // malformed key or signature
  }
}

/** Shape, version, server, clock and action of a request; returns the parsed payload. */
function parseRequest(body: unknown, action: OwnerAction): { req: OwnerRequest; p: OwnerPayload } {
  const req = body as Partial<OwnerRequest> | undefined;
  if (!req || typeof req.payload !== "string" || typeof req.sig !== "string") {
    throw new OwnerError(400, "Expected { payload, sig }.");
  }
  if (Buffer.byteLength(req.payload) > OWNER_MAX_PAYLOAD_BYTES) throw new OwnerError(400, "Payload too large.");
  let p: OwnerPayload;
  try {
    p = JSON.parse(req.payload);
  } catch {
    throw new OwnerError(400, "Payload is not JSON.");
  }
  if (!p || typeof p !== "object") throw new OwnerError(400, "Payload is not an object.");
  if (p.v !== OWNER_PROTOCOL_VERSION) throw new OwnerError(400, `Unsupported protocol version (expected ${OWNER_PROTOCOL_VERSION}).`);
  if (p.action !== action) throw new OwnerError(400, `Payload action is not '${action}'.`);
  if (p.server !== getServerDomain()) throw new OwnerError(400, `Payload is for '${p.server}', this is '${getServerDomain()}'.`);
  if (typeof p.ts !== "number" || Math.abs(Date.now() / 1000 - p.ts) > OWNER_MAX_SKEW_SECONDS) {
    throw new OwnerError(401, "Payload time is too far from the server's clock (check the host's time).");
  }
  if (typeof p.nonce !== "string" || !/^[0-9a-f]{16,64}$/.test(p.nonce)) throw new OwnerError(400, "Bad nonce.");
  return { req: req as OwnerRequest, p };
}

/** Single use: called only once the signature is valid, so a forged request burns nothing. */
async function useNonce(nonce: string): Promise<void> {
  const ok = await getRedisClient().set(`owner:nonce:${nonce}`, "1", "EX", NONCE_TTL_SECONDS, "NX");
  if (ok !== "OK") throw new OwnerError(409, "Request already used (replay).");
}

/** The stored key of `userid` signs `req`; returns the stored document. */
async function verifyStoredOwner(req: OwnerRequest, p: OwnerPayload) {
  if (typeof p.userid !== "string" || !p.userid) throw new OwnerError(400, "Missing userid.");
  const doc = await getUserDomain(p.userid);
  if (!doc?.publicKey) throw new OwnerError(404, "Unknown owner.");
  if (!(await safeVerify(doc.publicKey, req.sig, req.payload))) throw new OwnerError(401, "Invalid signature.");
  return doc;
}

async function claim(body: unknown) {
  const { req, p } = parseRequest(body, "claim");
  if (typeof p.pubkey !== "string" || !p.pubkey) throw new OwnerError(400, "Missing pubkey.");
  if (typeof p.domain !== "string" || !p.domain) throw new OwnerError(400, "Missing domain.");
  const domain = p.domain.trim().toLowerCase();
  if (!(await safeVerify(p.pubkey, req.sig, req.payload))) throw new OwnerError(401, "Invalid signature.");
  await useNonce(p.nonce);

  const userid = ownerIdFor(p.pubkey);
  const existing = await getUserDomain(userid);
  if (existing?.domainName) {
    // a re-run of the same install: same key, same name = nothing to do
    if (existing.domainName === domain && existing.publicKey === p.pubkey) {
      return { status: 200, body: { userid, domainName: domain, serverDomain: getServerDomain(), created: false } };
    }
    throw new OwnerError(409, "This key already owns a domain.");
  }
  const availability = await checkDomainAvailability(domain);
  if (!availability.available) throw new OwnerError(409, availability.message);

  await updateUserDomain(userid, {
    domainName: domain,
    serverDomain: getServerDomain(),
    publicKey: p.pubkey,
    claimedVia: "owner-api",
    createdate: new Date().toISOString(),
  });
  logDomainAssigned(domain, userid);
  return { status: 201, body: { userid, domainName: domain, serverDomain: getServerDomain(), created: true } };
}

async function rotate(body: unknown) {
  const { req, p } = parseRequest(body, "rotate");
  if (typeof p.newPubkey !== "string" || !p.newPubkey) throw new OwnerError(400, "Missing newPubkey.");
  if (typeof req.sig2 !== "string") throw new OwnerError(400, "Missing sig2 (the new key's signature).");
  await verifyStoredOwner(req, p);
  // proof the new key is held: a typo'd key would lock the owner out
  if (!(await safeVerify(p.newPubkey, req.sig2, req.payload))) throw new OwnerError(401, "Invalid sig2.");
  await useNonce(p.nonce);

  await updateUserDomain(p.userid as string, { publicKey: p.newPubkey, lastupdate: new Date().toISOString() });
  console.log("[owner] key rotated", { userid: p.userid });
  return { status: 200, body: { userid: p.userid, rotated: true } };
}

async function release(body: unknown) {
  const { req, p } = parseRequest(body, "release");
  const doc = await verifyStoredOwner(req, p);
  await useNonce(p.nonce);

  await deleteRoutes(p.userid as string);
  await clearDomainAssignment(p.userid as string);
  console.log("[owner] domain released", { userid: p.userid, domainName: doc.domainName });
  return { status: 200, body: { userid: p.userid, released: doc.domainName ?? null } };
}

function handle(fn: (body: unknown) => Promise<{ status: number; body: unknown }>, name: string) {
  return async (req: Request, res: Response) => {
    try {
      const out = await fn(req.body);
      return res.status(out.status).json(out.body);
    } catch (e) {
      if (e instanceof OwnerError) return res.status(e.status).json({ error: e.message });
      // updateUserDomain's own refusals (name taken meanwhile, invalid name)
      if (e instanceof Error && /not owned|already in use|not available|Domain name/.test(e.message)) {
        return res.status(409).json({ error: e.message });
      }
      console.error(`Error in POST /owner/v1/${name}`, e);
      return res.status(500).json({ error: "Internal error." });
    }
  };
}

export function ownerRoutes(router: express.Router): void {
  router.post("/owner/v1/claim", handle(claim, "claim"));
  router.post("/owner/v1/rotate", handle(rotate, "rotate"));
  router.post("/owner/v1/release", handle(release, "release"));
}
