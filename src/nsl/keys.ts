import { randomBytes } from "node:crypto";
import sodium from "libsodium-wrappers";
import { base36 } from "multiformats/bases/base36";
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

/**
 * The owner key as a person keeps it: 24 English words (BIP39) encoding the 32-byte
 * Ed25519 seed. The key pair is libsodium's crypto_sign_seed_keypair(seed), so its
 * base36 encodings are exactly those of library/KeyLib.ts (backend, dashboard): a key
 * from the dashboard (base36 private key = seed ‖ public key) converts to words and back.
 */

export interface OwnerKey {
  seed: Uint8Array;
  /** base36, as stored by the backend */
  pub: string;
  /** base36 64-byte libsodium secret key, as KeyLib.sign() takes it */
  priv: string;
  words: string;
}

async function fromSeed(seed: Uint8Array): Promise<OwnerKey> {
  await sodium.ready;
  const kp = sodium.crypto_sign_seed_keypair(seed);
  return {
    seed,
    pub: base36.encode(kp.publicKey),
    priv: base36.encode(kp.privateKey),
    words: entropyToMnemonic(seed, wordlist),
  };
}

export function newOwnerKey(): Promise<OwnerKey> {
  return fromSeed(new Uint8Array(randomBytes(32)));
}

/**
 * The key from what the owner typed: the 24 words, or a base36 private key (dashboard
 * era). Throws with a readable message when it is neither.
 */
export async function parseOwnerSecret(text: string): Promise<OwnerKey> {
  const t = text.trim();
  if (/^k[0-9a-z]+$/.test(t)) {
    let bytes: Uint8Array;
    try {
      bytes = base36.decode(t);
    } catch {
      throw new Error("Not a valid base36 private key.");
    }
    if (bytes.length !== 64) throw new Error("A private key is 64 bytes; this is not one (a public key or a signature?).");
    const key = await fromSeed(bytes.slice(0, 32));
    if (key.priv !== t) throw new Error("This private key is inconsistent (its public half does not match).");
    return key;
  }
  const words = t.toLowerCase().split(/[\s,]+/).filter(Boolean).join(" ");
  const count = words.split(" ").length;
  if (count !== 24) throw new Error(`Expected 24 words, got ${count}.`);
  if (!validateMnemonic(words, wordlist)) throw new Error("These words are not a valid key (a typo, or a word out of order).");
  return fromSeed(mnemonicToEntropy(words, wordlist));
}
