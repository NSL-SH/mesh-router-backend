import { expect } from "chai";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId, getTestUserData } from "./test-helpers.js";
import { getRedisClient } from "../redis/redisClient.js";
import { getActivityTimestamp, updateActivityTracking } from "../services/Routes.js";
import { checkReleaseNow, releaseNow } from "../services/DomainCleanup.js";

/**
 * `mesh-cli release <name>` (services/DomainCleanup.ts checkReleaseNow / releaseNow). Needs
 * Redis and MongoDB: see tests/README.md. Every document it writes is deleted after.
 */
describe("Release now", () => {
  const created: string[] = [];
  const DAY = 24 * 60 * 60 * 1000;

  before(() => {
    createTestApp(); // sets the test env (SERVER_DOMAIN, stores)
  });

  after(async () => {
    for (const id of created) await deleteTestUser(id);
  });

  async function owner(lastSeenMsAgo: number | null) {
    const id = generateTestUserId();
    created.push(id);
    await createTestUser(id); // its domainName is its id
    if (lastSeenMsAgo !== null) await getRedisClient().zadd("domains:activity", Date.now() - lastSeenMsAgo, id);
    return id;
  }

  it("refuses a name whose box is online, and leaves it assigned", async () => {
    const id = await owner(null);
    await updateActivityTracking(id);
    const check = await checkReleaseNow(id);
    expect(check.online).to.equal(true);
    expect(check.refused).to.be.a("string");
    let error: Error | null = null;
    await releaseNow(id).catch((e) => (error = e));
    expect(error).to.be.instanceOf(Error);
    expect((await getTestUserData(id))?.domainName).to.equal(id);
  });

  it("previews an offline name without changing it", async () => {
    const id = await owner(3 * DAY);
    const check = await checkReleaseNow(id);
    expect(check).to.include({ userId: id, online: false, inactiveDays: 3, refused: null });
    expect((await getTestUserData(id))?.domainName).to.equal(id);
  });

  it("releases an offline name before its countdown ends", async () => {
    const id = await owner(2 * DAY);
    const check = await releaseNow(id);
    expect(check.userId).to.equal(id);
    const data = await getTestUserData(id);
    expect(data?.domainName).to.equal(undefined);
    expect(data?.publicKey).to.equal(undefined);
    expect(await getActivityTimestamp(id)).to.equal(null);
    expect((await checkReleaseNow(id)).refused).to.equal("no owner holds this name");
  });
});
