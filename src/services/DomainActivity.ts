/**
 * The active-domain list: every name whose box registered routes within INACTIVE_DOMAIN_DAYS,
 * split into online and offline, with the time left before the nightly cleanup releases it.
 * Served by GET /domains/active and by `mesh-cli domains` (the admin page's Domains screen).
 */
import { getServerDomain, getInactiveDomainDays, getDnsGatewayIps } from "../configuration/config.js";
import { getActiveUserIds, getActivityTimestamp, getRoutes, getRoutesTTL, Route } from "./Routes.js";
import { getUserDomain } from "./Domain.js";
import { isUserZonesEnabled, viewUser } from "./DnsZones.js";
import { NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";

/** Routes refresh every ~300 s (agent + tunnel): 660 s leaves room for one missed refresh. */
export const ONLINE_THRESHOLD_SECONDS = 660;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * What our nameservers do for a user (the `dns` block of /resolve/v2 and /domains/active),
 * or undefined when user zones are off. `live` = the parent zone delegates to us;
 * `delegated` is the same value, kept for the clients that read the older field.
 */
export async function dnsSummary(uid: string, data: NSLRouterData, routes: Route[] | null) {
  if (!isUserZonesEnabled()) return undefined;
  const view = await viewUser({ uid, label: data.domainName, dns: data.dns }, routes);
  return {
    delegated: !!data.dns?.live,
    live: !!data.dns?.live,
    force: data.dns?.force ?? "auto",
    hostForce: data.dns?.hostForce ?? {},
    answer: view.answer.kind,
    reason: view.answer.reason,
    // the addresses the user's names answer right now (its gateways, or the box; every
    // configured gateway while the zone is dormant or pending): what a handover check
    // (install.sh, the orchestrator) must find serving a trusted certificate
    answerIps: data.dns?.live ? view.answer.ips : getDnsGatewayIps(),
    certNotAfter: view.probe?.cert === "trusted" ? view.probe.notAfter ?? null : null,
  };
}

/** Online state and time left before release, from the last route registration. */
export function activityStatus(
  lastRouteRegistration: string | null,
  now: number,
  inactiveDays: number,
  onlineThresholdSeconds = ONLINE_THRESHOLD_SECONDS,
): { online: boolean; releaseIn: string; releaseInMs: number } {
  const releaseCutoffMs = inactiveDays * DAY_MS;
  const lastRegMs = lastRouteRegistration ? new Date(lastRouteRegistration).getTime() : 0;
  const online = lastRegMs > 0 && (now - lastRegMs) / 1000 <= onlineThresholdSeconds;
  const activityAgeMs = lastRegMs > 0 ? now - lastRegMs : releaseCutoffMs;
  const releaseInMs = Math.max(0, releaseCutoffMs - activityAgeMs);
  const days = Math.floor(releaseInMs / DAY_MS);
  const hours = Math.floor((releaseInMs % DAY_MS) / HOUR_MS);
  return { online, releaseIn: days > 0 ? `${days}d ${hours}h` : `${hours}h`, releaseInMs };
}

export interface ActiveDomain {
  userId: string;
  domainName: string;
  domain: string;
  online: boolean;
  lastRouteRegistration: string | null;
  routesTtl: number;
  routeCount: number;
  routes: Route[];
  releaseIn: string;
  releaseInMs: number;
  dns?: Awaited<ReturnType<typeof dnsSummary>>;
}

export interface ActiveDomains {
  online: ActiveDomain[];
  offline: ActiveDomain[];
  summary: { total: number; online: number; offline: number; inactiveDays: number };
}

/** Online sorted by name, offline by release time (soonest first). */
export async function listActiveDomains(now = Date.now()): Promise<ActiveDomains> {
  const inactiveDays = getInactiveDomainDays();
  const online: ActiveDomain[] = [];
  const offline: ActiveDomain[] = [];

  for (const userId of await getActiveUserIds(inactiveDays)) {
    try {
      const userData = await getUserDomain(userId);
      if (!userData || !userData.domainName) continue;

      const activityTs = await getActivityTimestamp(userId);
      const lastRouteRegistration = activityTs
        ? new Date(activityTs).toISOString()
        : userData.lastRouteRegistration || null;
      const routes = await getRoutes(userId);
      const routesTtl = await getRoutesTTL(userId);
      const status = activityStatus(lastRouteRegistration, now, inactiveDays);

      const entry: ActiveDomain = {
        userId,
        domainName: userData.domainName,
        domain: `${userData.domainName}.${getServerDomain()}`,
        online: status.online,
        lastRouteRegistration,
        routesTtl,
        routeCount: routes?.length || 0,
        routes: routes || [],
        releaseIn: status.releaseIn,
        releaseInMs: status.releaseInMs,
        ...(isUserZonesEnabled() ? { dns: await dnsSummary(userId, userData, routes) } : {}),
      };
      (status.online ? online : offline).push(entry);
    } catch (error) {
      console.error(`Error fetching domain for user ${userId}:`, error);
    }
  }

  online.sort((a, b) => a.domainName.localeCompare(b.domainName));
  offline.sort((a, b) => a.releaseInMs - b.releaseInMs);

  return {
    online,
    offline,
    summary: { total: online.length + offline.length, online: online.length, offline: offline.length, inactiveDays },
  };
}
