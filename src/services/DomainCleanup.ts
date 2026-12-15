import { getInactiveDomainDays } from "../configuration/config.js";
import { getInactiveUserIds, removeFromActivityTracking, getActivityTimestamp, deleteRoutes } from "./Routes.js";
import { getDomain, getUserDomain, clearDomainAssignment } from "./Domain.js";
import { logDomainReleased, logDomainReleasedNow } from "./DomainLogger.js";
import { activityStatus } from "./DomainActivity.js";

export interface CleanupResult {
  releasedCount: number;
  domains: string[];
}

/**
 * Runs the domain cleanup process.
 * Identifies inactive domains and releases them.
 *
 * Steps:
 * 1. Get inactive userIds from Redis (sorted set)
 * 2. For each userId:
 *    a. Fetch domain from the store
 *    b. Log RELEASED event
 *    c. Clear domain fields (domainName, publicKey)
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

      // Clear domain assignment in the store (keeps user doc)
      await clearDomainAssignment(userId);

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

  return {
    releasedCount: releasedDomains.length,
    domains: releasedDomains,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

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
  return {
    domainName,
    userId: found.uid,
    lastRouteRegistration,
    inactiveDays: lastMs ? Math.floor((now - lastMs) / DAY_MS) : null,
    online: status.online,
    releaseIn: status.releaseIn,
    refused: status.online ? "its box is online (routes registered in the last 11 minutes)" : null,
  };
}

/**
 * Releases one offline name now instead of when its INACTIVE_DOMAIN_DAYS countdown ends: the
 * nightly cleanup's steps (log, clear the assignment, drop activity tracking) plus its stale
 * routes. Throws when checkReleaseNow() refuses.
 */
export async function releaseNow(domainName: string): Promise<ReleaseNowCheck> {
  const check = await checkReleaseNow(domainName);
  if (check.refused || !check.userId) throw new Error(`${domainName} not released: ${check.refused}`);
  logDomainReleasedNow(domainName, check.userId, check.inactiveDays ?? 0);
  await clearDomainAssignment(check.userId);
  await removeFromActivityTracking(check.userId);
  await deleteRoutes(check.userId);
  return check;
}
