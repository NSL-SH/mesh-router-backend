/**
 * mesh-cli cleanup [--unused] [--apply] [--json]
 *
 * The domain cleanup (services/DomainCleanup.ts, also run by the backend's own cron): releases
 * the names of owners not seen for INACTIVE_DOMAIN_DAYS, and the names held UNUSED_NAME_DAYS
 * without a box. Dry-run by default (lists what would be released, and every name without a
 * box with its release date); `--apply` releases. `--unused` leaves the inactive owners alone.
 * Replaces the HTTP `POST /admin/cleanup` for operators: no token, run inside the backend
 * container.
 */
import { hasFlag, MISSING } from "../cli/format.js";
import { getInactiveDomainDays, getUnusedNameDays } from "../configuration/config.js";
import { getInactiveUserIds } from "../services/Routes.js";
import { getUserDomain, zoneRemovalsDone } from "../services/Domain.js";
import { listUnusedNames, releaseUnused, runCleanup } from "../services/DomainCleanup.js";
import { closeRedisClient } from "../redis/redisClient.js";
import { closeMongo } from "../store/mongo.js";

export async function main(argv: string[]): Promise<void> {
  const apply = hasFlag(argv, "apply");
  const json = hasFlag(argv, "json");
  const unusedOnly = hasFlag(argv, "unused");
  const inactiveDays = getInactiveDomainDays();
  const unusedDays = getUnusedNameDays();
  try {
    if (apply) {
      const u = unusedOnly ? await releaseUnused() : null;
      const r = u
        ? { releasedCount: u.released.length, domains: u.released, unused: u.released, countdownStarted: u.countdownStarted }
        : await runCleanup();
      if (json) console.log(JSON.stringify({ applied: true, inactiveDays, unusedDays, ...r }, null, 2));
      else {
        console.log(`${r.releasedCount} name(s) released${r.domains.length ? `: ${r.domains.join(", ")}` : ""}`);
        if (r.countdownStarted) console.log(`${r.countdownStarted} unused name(s): ${unusedDays}-day countdown started`);
      }
      return;
    }
    const wouldRelease: Array<{ userId: string; domainName: string }> = [];
    for (const userId of unusedOnly ? [] : await getInactiveUserIds(inactiveDays)) {
      const data = await getUserDomain(userId);
      if (data?.domainName) wouldRelease.push({ userId, domainName: data.domainName });
    }
    const now = Date.now();
    const unused = (await listUnusedNames()).map((u) => ({
      userId: u.userId,
      domainName: u.domainName,
      lastSeen: u.lastSeen,
      releaseAt: u.releaseAt === null ? null : new Date(u.releaseAt).toISOString(),
      due: u.releaseAt !== null && u.releaseAt <= now,
    }));
    const due = unused.filter((u) => u.due).length;
    if (json) {
      console.log(JSON.stringify({ applied: false, inactiveDays, unusedDays, wouldRelease, unused, count: wouldRelease.length + due }, null, 2));
      return;
    }
    if (!unusedOnly) {
      for (const w of wouldRelease) console.log(`  would release ${w.domainName} (${w.userId})`);
      console.log(`${wouldRelease.length} name(s) inactive for ${inactiveDays}+ days\n`);
    }
    for (const u of unused) {
      const when = u.due ? "would release now" : u.releaseAt ? `release on ${u.releaseAt.slice(0, 10)}` : "countdown not started";
      console.log(`  ${u.domainName.padEnd(28)}  ${when.padEnd(22)}  last seen ${u.lastSeen ?? MISSING}  (${u.userId})`);
    }
    console.log(`${unused.length} name(s) without a box, ${due} held ${unusedDays}+ days`);
    console.log("\ndry-run, pass --apply to release");
  } finally {
    await zoneRemovalsDone();
    await closeRedisClient();
    await closeMongo();
  }
}
