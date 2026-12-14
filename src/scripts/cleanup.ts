/**
 * mesh-cli cleanup [--apply] [--json]
 *
 * The inactive-domain cleanup (services/DomainCleanup.ts, also run by the backend's own
 * cron): releases the names of owners not seen for INACTIVE_DOMAIN_DAYS. Dry-run by
 * default (lists what would be released); `--apply` releases. Replaces the HTTP
 * `POST /admin/cleanup` for operators: no token, run inside the backend container.
 */
import { initializeFbForStore } from "../firebase/firebaseIntegration.js";
import { hasFlag } from "../cli/format.js";
import { getInactiveDomainDays } from "../configuration/config.js";
import { getInactiveUserIds } from "../services/Routes.js";
import { getUserDomain } from "../services/Domain.js";
import { runCleanup } from "../services/DomainCleanup.js";
import { closeRedisClient } from "../redis/redisClient.js";
import { closeMongo } from "../store/mongo.js";

export async function main(argv: string[]): Promise<void> {
  const apply = hasFlag(argv, "apply");
  const json = hasFlag(argv, "json");
  initializeFbForStore();
  const inactiveDays = getInactiveDomainDays();
  try {
    if (apply) {
      const r = await runCleanup();
      if (json) console.log(JSON.stringify({ applied: true, inactiveDays, ...r }, null, 2));
      else console.log(`${r.releasedCount} name(s) released${r.domains.length ? `: ${r.domains.join(", ")}` : ""}`);
      return;
    }
    const wouldRelease: Array<{ userId: string; domainName: string }> = [];
    for (const userId of await getInactiveUserIds(inactiveDays)) {
      const data = await getUserDomain(userId);
      if (data?.domainName) wouldRelease.push({ userId, domainName: data.domainName });
    }
    if (json) {
      console.log(JSON.stringify({ applied: false, inactiveDays, wouldRelease, count: wouldRelease.length }, null, 2));
      return;
    }
    for (const w of wouldRelease) console.log(`  would release ${w.domainName} (${w.userId})`);
    console.log(`\n${wouldRelease.length} name(s) inactive for ${inactiveDays}+ days — dry-run, pass --apply to release`);
  } finally {
    await closeRedisClient();
    await closeMongo();
  }
}
