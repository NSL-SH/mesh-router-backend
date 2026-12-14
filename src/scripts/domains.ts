/**
 * mesh-cli domains [--json]
 *
 * The active domains (services/DomainActivity.ts, same list as GET /domains/active): every
 * name whose box registered routes within INACTIVE_DOMAIN_DAYS, online first, then offline
 * by release time. Read-only. The admin page's Domains screen runs it with --json.
 */
import { initializeFbForStore } from "../firebase/firebaseIntegration.js";
import { hasFlag, MISSING, renderTable } from "../cli/format.js";
import { listActiveDomains } from "../services/DomainActivity.js";
import { closeRedisClient } from "../redis/redisClient.js";
import { closeMongo } from "../store/mongo.js";

export async function main(argv: string[]): Promise<void> {
  const json = hasFlag(argv, "json");
  initializeFbForStore();
  try {
    const r = await listActiveDomains();
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    renderTable(
      ["domain", "state", "last seen", "routes", "release in", "dns"],
      [...r.online, ...r.offline].map((d) => [
        d.domain,
        d.online ? "online" : "offline",
        d.lastRouteRegistration ?? MISSING,
        d.routes.map((x) => x.source).join(",") || MISSING,
        d.releaseIn,
        d.dns ? `${d.dns.live ? "live" : "dormant"}/${d.dns.answer}` : MISSING,
      ])
    );
    const s = r.summary;
    console.log(`\n${s.total} active (${s.online} online, ${s.offline} offline); released after ${s.inactiveDays} days without routes`);
  } finally {
    await closeRedisClient();
    await closeMongo();
  }
}
