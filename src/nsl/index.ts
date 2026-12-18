/**
 * nsl — the owner CLI of an nsl.sh domain (epic: nsl.sh without accounts).
 *
 * Shipped as the image ghcr.io/nsl-sh/nsl-cli (Dockerfile.cli). The owner key never
 * touches a disk: it is read from stdin (piped) or typed at the terminal, and the
 * container is thrown away (`docker run --rm -i`).
 *
 *   docker run --rm -it ghcr.io/nsl-sh/nsl-cli keygen
 *   echo "$WORDS" | docker run --rm -i ghcr.io/nsl-sh/nsl-cli claim alice --backend https://nsl.sh
 *
 * Human output goes to stderr, machine output (--json) to stdout, so an installer can
 * show the words to the person and still capture the result.
 */
import { readFileSync } from "node:fs";
import QRCode from "qrcode";
import { sign } from "../library/KeyLib.js";
import { buildOwnerPayload, type OwnerAction } from "../library/OwnerMessage.js";
import { newOwnerKey, parseOwnerSecret, type OwnerKey } from "./keys.js";

type Args = { positional: string[]; flags: Map<string, string | true> };

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { positional.push(a); continue; }
    const [name, inline] = a.slice(2).split("=", 2);
    if (inline !== undefined) flags.set(name, inline);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--") && VALUE_FLAGS.has(name)) flags.set(name, argv[++i]);
    else flags.set(name, true);
  }
  return { positional, flags };
}
const VALUE_FLAGS = new Set(["backend", "userid"]);

const say = (s = "") => process.stderr.write(s + "\n");

function flag(args: Args, name: string): string | undefined {
  const v = args.flags.get(name);
  return typeof v === "string" ? v : undefined;
}

/** The owner secret (24 words or a base36 private key): stdin, or the terminal. */
async function readSecret(prompt = "Owner key (24 words): "): Promise<OwnerKey> {
  let text = "";
  if (!process.stdin.isTTY) {
    text = readFileSync(0, "utf8");
  } else {
    process.stderr.write(prompt);
    text = await new Promise<string>((resolve) => {
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => {
        buf += d;
        if (buf.includes("\n")) { process.stdin.pause(); resolve(buf); }
      });
    });
  }
  if (!text.trim()) throw new Error("No owner key given (pipe the 24 words on stdin, or run with -it and type them).");
  return parseOwnerSecret(text);
}

function apiBase(args: Args): string {
  const b = flag(args, "backend");
  if (!b) throw new Error("--backend <url> is required (e.g. https://nsl.sh).");
  if (!/^https?:\/\/[^\s,]+$/.test(b)) throw new Error(`--backend must be an http(s) URL: ${b}`);
  return b.replace(/\/+$/, "");
}

async function api(base: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/router/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, body };
}

async function serverDomain(base: string): Promise<string> {
  const { status, body } = await api(base, "/version");
  if (status !== 200 || typeof body?.serverDomain !== "string") throw new Error(`${base} did not answer /router/api/version.`);
  return body.serverDomain;
}

async function ownerCall(base: string, action: OwnerAction, key: OwnerKey, fields: Record<string, string>, coSigner?: OwnerKey) {
  const payload = buildOwnerPayload({ action, server: await serverDomain(base), ...fields });
  const body: Record<string, string> = { payload, sig: await sign(key.priv, payload) };
  if (coSigner) body.sig2 = await sign(coSigner.priv, payload);
  const res = await api(base, `/owner/v1/${action}`, { method: "POST", body: JSON.stringify(body) });
  if (res.status >= 300) throw new Error(`${action} refused (${res.status}): ${res.body?.error ?? "no detail"}`);
  return res.body;
}

async function showWords(key: OwnerKey): Promise<void> {
  const words = key.words.split(" ");
  const rows = [0, 1, 2, 3, 4, 5].map((r) =>
    [0, 6, 12, 18].map((c) => `${String(r + c + 1).padStart(2)}. ${words[r + c].padEnd(9)}`).join("   "));
  const title = " YOUR OWNER KEY: write these 24 words down, in order ";
  const inner = Math.max(...rows.map((r) => r.length), title.length + 2) + 2;
  say("");
  say(`  ┌─${title}${"─".repeat(inner - title.length - 1)}┐`);
  for (const row of rows) say(`  │ ${row.padEnd(inner - 2)} │`);
  say(`  └${"─".repeat(inner)}┘`);
  say("  Or scan this QR code (it holds the same 24 words):");
  say(await QRCode.toString(key.words, { type: "terminal", small: true, errorCorrectionLevel: "M" }));
  say("  They are the only way to rotate, release or move your domain. They are");
  say("  not stored on this server or anywhere else: lose them and nobody can help.");
  say("");
}

function out(args: Args, json: unknown, human: () => void): void {
  if (args.flags.has("json")) process.stdout.write(JSON.stringify(json) + "\n");
  else human();
}

const providerStr = (base: string, userid: string, sig: string) => `${base},${userid},${sig}`;

type Owner = { userid: string; domainName?: string };

/** The owner ids holding this key, from the backend (an id is random, not derived from the key). */
async function ownersOf(base: string, pubkey: string): Promise<Owner[]> {
  const { status, body } = await api(base, `/owner/v1/key/${pubkey}`);
  if (status !== 200 || !Array.isArray(body?.owners)) {
    throw new Error(`${base} could not look the key up (${status}): ${body?.error ?? "is the backend 3.2.0 or newer?"}`);
  }
  return body.owners;
}

/** --userid, else the one owner id the backend knows for this key. */
async function useridFor(a: Args, base: string, key: OwnerKey): Promise<string> {
  const given = flag(a, "userid");
  if (given) return given;
  const owners = await ownersOf(base, key.pub);
  if (owners.length === 1) return owners[0].userid;
  if (!owners.length) throw new Error("this key owns nothing on this backend (pass --userid <id> if you know it).");
  throw new Error(`this key holds several owner ids (${owners.map((o) => o.userid).join(", ")}): pass --userid <id>.`);
}

const COMMANDS: Record<string, { usage: string; run: (a: Args) => Promise<void> }> = {
  keygen: {
    usage: "keygen [--json] [--quiet]          new owner key: shows the 24 words + QR",
    async run(a) {
      const key = await newOwnerKey();
      if (!a.flags.has("quiet")) await showWords(key);
      out(a, { words: key.words, pubkey: key.pub }, () => {
        say(`  public key: ${key.pub}`);
      });
    },
  },
  show: {
    usage: "show                                shows a key's 24 words + QR again (key on stdin)",
    async run() {
      await showWords(await readSecret());
    },
  },
  recover: {
    usage: "recover [--backend <url>] [--json]  key on stdin -> public key; with --backend, the owner ids and names it holds",
    async run(a) {
      const key = await readSecret();
      const owners = a.flags.has("backend") ? await ownersOf(apiBase(a), key.pub) : undefined;
      out(a, { pubkey: key.pub, ...(owners ? { owners } : {}) }, () => {
        say(`public key: ${key.pub}`);
        if (!owners) return;
        if (!owners.length) say("owns nothing on this backend");
        for (const o of owners) say(`owner id ${o.userid}${o.domainName ? `: ${o.domainName}` : " (no name)"}`);
      });
    },
  },
  sign: {
    usage: "sign <message>                      key on stdin -> signature (base36)",
    async run(a) {
      const msg = a.positional[0];
      if (!msg) throw new Error("sign <message>");
      process.stdout.write((await sign((await readSecret()).priv, msg)) + "\n");
    },
  },
  claim: {
    usage: "claim <name> --backend <url> [--json]   key on stdin -> claims <name>, prints the PROVIDER_STR",
    async run(a) {
      const name = a.positional[0];
      if (!name) throw new Error("claim <name> --backend <url>");
      const base = apiBase(a);
      const key = await readSecret();
      const r = await ownerCall(base, "claim", key, { domain: name, pubkey: key.pub });
      const sig = await sign(key.priv, r.userid);
      out(a, { ...r, providerStr: providerStr(base, r.userid, sig) }, () => {
        say(`${r.created ? "claimed" : "already yours"}: ${r.domainName}.${r.serverDomain} (owner id ${r.userid})`);
        process.stdout.write(providerStr(base, r.userid, sig) + "\n");
      });
    },
  },
  "provider-str": {
    usage: "provider-str --backend <url> [--userid <id>]   key on stdin -> PROVIDER_STR for a box",
    async run(a) {
      const base = apiBase(a);
      const key = await readSecret();
      const userid = await useridFor(a, base, key);
      process.stdout.write(providerStr(base, userid, await sign(key.priv, userid)) + "\n");
    },
  },
  rotate: {
    usage: "rotate --backend <url> [--userid <id>] [--json]   current key on stdin -> new key (words + QR), new PROVIDER_STR",
    async run(a) {
      const base = apiBase(a);
      const current = await readSecret("Current owner key (24 words): ");
      const userid = await useridFor(a, base, current);
      const next = await newOwnerKey();
      // shown BEFORE the server switches: once it has, these words are the only way back in
      if (!a.flags.has("quiet")) await showWords(next);
      await ownerCall(base, "rotate", current, { userid, newPubkey: next.pub }, next);
      const str = providerStr(base, userid, await sign(next.priv, userid));
      out(a, { userid, words: next.words, pubkey: next.pub, providerStr: str }, () => {
        say("Key rotated. The old words and every box's old PROVIDER_STR no longer work.");
        say("Put this PROVIDER_STR on your box (install.sh --provider …):");
        process.stdout.write(str + "\n");
      });
    },
  },
  release: {
    usage: "release --backend <url> [--userid <id>] --yes   key on stdin -> gives the domain up",
    async run(a) {
      if (!a.flags.has("yes")) throw new Error("release frees your domain for anyone to take: pass --yes to confirm.");
      const base = apiBase(a);
      const key = await readSecret();
      const r = await ownerCall(base, "release", key, { userid: await useridFor(a, base, key) });
      out(a, r, () => say(`released: ${r.released}`));
    },
  },
};

function help(): void {
  say("nsl — owner CLI for an nsl.sh domain. The key is read from stdin or the terminal, never from argv.");
  say("");
  for (const c of Object.values(COMMANDS)) say("  nsl " + c.usage);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return help();
  const c = COMMANDS[cmd];
  if (!c) {
    help();
    throw new Error(`unknown command '${cmd}'`);
  }
  await c.run(parseArgs(rest));
}

main().then(
  () => process.exit(0),
  (e) => {
    say(`nsl: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  },
);
