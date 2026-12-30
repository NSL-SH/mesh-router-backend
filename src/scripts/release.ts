/**
 * mesh-cli release <name> [--apply] [--json]
 *
 * Releases one name now instead of waiting for the nightly cleanup to reach the end of its
 * INACTIVE_DOMAIN_DAYS countdown (services/DomainCleanup.ts releaseNow). Only an offline name:
 * a box that registered routes in the last 11 minutes is refused. Dry-run by default (shows
 * the owner, last seen and the time it would otherwise have left); `--apply` releases.
 * The admin page's Domains screen runs it as "Release now…" on an offline row.
 */
import { hasFlag, positionals } from "../cli/format.js";
import { zoneRemovalsDone } from "../services/Domain.js";
import { checkReleaseNow, releaseNow } from "../services/DomainCleanup.js";
import { closeRedisClient } from "../redis/redisClient.js";
import { closeMongo } from "../store/mongo.js";

export async function main(argv: string[]): Promise<void> {
  const [name] = positionals(argv);
  if (!name) throw new Error("usage: mesh-cli release <name> [--apply] [--json]");
  const apply = hasFlag(argv, "apply");
  const json = hasFlag(argv, "json");
  try {
    const check = apply ? await releaseNow(name).catch((e) => ({ error: e as Error })) : await checkReleaseNow(name);
    if ("error" in check) {
      if (json) console.log(JSON.stringify({ applied: false, domainName: name, error: check.error.message }, null, 2));
      else console.error(check.error.message);
      process.exitCode = 1;
      return;
    }
    if (json) {
      console.log(JSON.stringify({ applied: apply && !check.refused, ...check }, null, 2));
    } else {
      console.log(`  name          ${check.domainName}`);
      console.log(`  owner         ${check.userId ?? "—"}`);
      console.log(`  last seen     ${check.lastRouteRegistration ?? "never"}${check.inactiveDays !== null ? ` (${check.inactiveDays} d ago)` : ""}`);
      console.log(`  state         ${check.online ? "online" : "offline"}`);
      if (check.releaseIn) console.log(`  release in    ${check.releaseIn} (nightly cleanup)`);
      console.log("");
      if (check.refused) console.log(`refused: ${check.refused}`);
      else if (apply) console.log(`released: ${check.domainName} is free for anyone to claim`);
      else console.log("dry-run, pass --apply to release it now");
    }
    if (check.refused) process.exitCode = 1;
  } finally {
    await zoneRemovalsDone();
    await closeRedisClient();
    await closeMongo();
  }
}
