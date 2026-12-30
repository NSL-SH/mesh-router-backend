import { getInactiveDomainDays, getUnusedNameDays } from "../configuration/config.js";
import { getInactiveUserIds, removeFromActivityTracking, getActivityTimestamp, deleteRoutes } from "./Routes.js";
import { deleteUnusedDomain, deleteUserDomain, getAllUserDomains, getDomain, getUserDomain } from "./Domain.js";
import { updateFields } from "../store/NslRouterStore.js";
import { NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";
import { logDomainReleased, logDomainReleasedNow, logDomainReleasedUnused } from "./DomainLogger.js";
import { activityStatus } from "./DomainActivity.js";

export interface CleanupResult {
  /** Names released, whatever the reason. */
  releasedCount: number;
  domains: string[];
  /** Of which: names no box is tracked for, held past UNUSED_NAME_DAYS. */
  unused: string[];
  /** Names without a box whose countdown started with this run. */
  countdownStarted: number;
}

/**
 * Runs the domain cleanup process: the inactive boxes' names below, then releaseUnused().
 * Identifies inactive domains and releases them.
 *
 * Steps:
 * 1. Get inactive userIds from Redis (sorted set)
 * 2. For each userId:
 *    a. Fetch domain from the store
 *    b. Log RELEASED event
 *    c. Delete the owner's record (Domain.ts deleteUserDomain)
 *    d. Remove from Redis activity set
 * 3. Return summary
 */
export async function runCleanup(): Promise<CleanupResult> {
  const inactiveDays = getInactiveDomainDays();
  const releasedDomains: string[] = [];

  console.log(`Starting domain cleanup (inactivity threshold: ${inactiveDays} days)`);

  // Get inactive user IDs from Redis
  const inactiveUserIds = await getInactiveUserIds(inactiveDays);

  console.log(`Found ${inactiveUserIds.length} potentially inactive users`);

  for (const userId of inactiveUserIds) {
    try {
      // Fetch domain info from the store
      const userData = await getUserDomain(userId);

      if (!userData || !userData.domainName) {
        // User doesn't have a domain, just clean up Redis
        await removeFromActivityTracking(userId);
        continue;
      }

      const domainName = userData.domainName;

      // Calculate actual inactive days for logging
      const activityTimestamp = await getActivityTimestamp(userId);
      const actualInactiveDays = activityTimestamp
        ? Math.floor((Date.now() - activityTimestamp) / (24 * 60 * 60 * 1000))
        : inactiveDays;

      // Log the release event
      logDomainReleased(domainName, userId, actualInactiveDays);

      await deleteUserDomain(userId);

      // Remove from Redis activity tracking
      await removeFromActivityTracking(userId);

      releasedDomains.push(domainName);
      console.log(`Released domain: ${domainName} (user: ${userId}, inactive: ${actualInactiveDays} days)`);

    } catch (error) {
      console.error(`Error processing user ${userId} during cleanup:`, error);
      // Continue with other users even if one fails
    }
  }

  console.log(`Domain cleanup complete: ${releasedDomains.length} domains released`);

  const unused = await releaseUnused();
  const domains = [...releasedDomains, ...unused.released];
  return {
    releasedCount: domains.length,
    domains,
    unused: unused.released,
    countdownStarted: unused.countdownStarted,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UnusedName {
  userId: string;
  domainName: string;
  data: NSLRouterData;
  /** Last box registration; null = never. */
  lastSeen: string | null;
  /** Start of the countdown (the later of the assignment and the last registration); null = not started. */
  since: number | null;
  /** When the cleanup releases it; null = the countdown starts at its next run. */
  releaseAt: number | null;
}

/** When the countdown of a name without a box started; null when its record has no assignment date. */
function unusedSince(data: NSLRouterData): number | null {
  const created = data.createdate ? new Date(data.createdate).getTime() : NaN;
  if (isNaN(created)) return null;
  const seen = data.lastRouteRegistration ? new Date(data.lastRouteRegistration).getTime() : NaN;
  return isNaN(seen) ? created : Math.max(created, seen);
}

/**
 * The names no box is tracked for, soonest release first. The inactive-box cleanup works from
 * the Redis activity set, so it never sees a name whose box never registered, or whose entry
 * was lost with Redis: these are held UNUSED_NAME_DAYS.
 */
export async function listUnusedNames(): Promise<UnusedName[]> {
  const holdMs = getUnusedNameDays() * DAY_MS;
  const out: UnusedName[] = [];
  for (const { userId, data } of await getAllUserDomains()) {
    if ((await getActivityTimestamp(userId)) !== null) continue; // tracked: INACTIVE_DOMAIN_DAYS applies
    const since = unusedSince(data);
    out.push({
      userId, domainName: data.domainName, data, lastSeen: data.lastRouteRegistration ?? null,
      since, releaseAt: since === null ? null : since + holdMs,
    });
  }
  return out.sort((a, b) => (a.releaseAt ?? Infinity) - (b.releaseAt ?? Infinity) || a.domainName.localeCompare(b.domainName));
}

/**
 * Releases the names held UNUSED_NAME_DAYS without a box. A name with no assignment date (made
 * before 3.5.0) gets today's: its countdown starts now, it is never released on first sight.
 */
export async function releaseUnused(now = Date.now()): Promise<{ released: string[]; countdownStarted: number }> {
  const released: string[] = [];
  let countdownStarted = 0;
  for (const u of await listUnusedNames()) {
    try {
      if (u.since === null || u.releaseAt === null) {
        await updateFields(u.userId, { createdate: new Date(now).toISOString() });
        countdownStarted++;
      } else if (u.releaseAt <= now && (await deleteUnusedDomain(u.userId, u.data))) {
        const days = Math.floor((now - u.since) / DAY_MS);
        logDomainReleasedUnused(u.domainName, u.userId, days);
        console.log(`Released unused name: ${u.domainName} (user: ${u.userId}, no box for ${days} days)`);
        released.push(u.domainName);
      }
    } catch (error) {
      console.error(`Error processing unused name ${u.domainName} during cleanup:`, error);
    }
  }
  if (countdownStarted) console.log(`Unused-name countdown started for ${countdownStarted} name(s) (${getUnusedNameDays()} days)`);
  return { released, countdownStarted };
}

export interface ReleaseNowCheck {
  domainName: string;
  userId: string | null;
  lastRouteRegistration: string | null;
  /** Whole days since the box last registered routes; null when it never did. */
  inactiveDays: number | null;
  online: boolean;
  /** Time left before the nightly cleanup would release it anyway. */
  releaseIn: string | null;
  /** Why the name cannot be released now; null when it can. */
  refused: string | null;
}

/**
 * What `mesh-cli release <name>` would do: the name's owner, how long its box has been silent,
 * and whether it may be released ahead of the nightly cleanup. A name whose box is online is
 * refused: releasing it would cut a box that is working.
 */
export async function checkReleaseNow(domainName: string, now = Date.now()): Promise<ReleaseNowCheck> {
  const found = await getDomain(domainName);
  if (!found) {
    return { domainName, userId: null, lastRouteRegistration: null, inactiveDays: null, online: false, releaseIn: null, refused: "no owner holds this name" };
  }
  const ts = await getActivityTimestamp(found.uid);
  const lastRouteRegistration = ts ? new Date(ts).toISOString() : found.domain.lastRouteRegistration || null;
  const status = activityStatus(lastRouteRegistration, now, getInactiveDomainDays());
  const lastMs = lastRouteRegistration ? new Date(lastRouteRegistration).getTime() : 0;
  // no box tracked: the unused-name countdown applies, not the inactive one
  const since = ts ? null : unusedSince(found.domain);
  const releaseIn = ts ? status.releaseIn
    : since === null ? `${getUnusedNameDays()}d 0h`
    : activityStatus(new Date(since).toISOString(), now, getUnusedNameDays()).releaseIn;
  return {
    domainName,
    userId: found.uid,
    lastRouteRegistration,
    inactiveDays: lastMs ? Math.floor((now - lastMs) / DAY_MS) : null,
    online: status.online,
    releaseIn,
    refused: status.online ? "its box is online (routes registered in the last 11 minutes)" : null,
  };
}

/**
 * Releases one offline name now instead of when its INACTIVE_DOMAIN_DAYS countdown ends: the
 * nightly cleanup's steps (log, delete the record, drop activity tracking) plus its stale
 * routes. Throws when checkReleaseNow() refuses.
 */
export async function releaseNow(domainName: string): Promise<ReleaseNowCheck> {
  const check = await checkReleaseNow(domainName);
  if (check.refused || !check.userId) throw new Error(`${domainName} not released: ${check.refused}`);
  logDomainReleasedNow(domainName, check.userId, check.inactiveDays ?? 0);
  await deleteUserDomain(check.userId);
  await removeFromActivityTracking(check.userId);
  await deleteRoutes(check.userId);
  return check;
}
