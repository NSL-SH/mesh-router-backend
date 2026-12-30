import { expect } from "chai";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId, getTestUserData } from "./test-helpers.js";
import { deleteUnusedDomain, updateLastRouteRegistration, updateUserDomain } from "../services/Domain.js";
import { checkReleaseNow, listUnusedNames, releaseUnused, runCleanup } from "../services/DomainCleanup.js";
import { removeFromActivityTracking, updateActivityTracking } from "../services/Routes.js";
import { updateFields } from "../store/NslRouterStore.js";

/**
 * Names held without a box (services/DomainCleanup.ts releaseUnused). Needs Redis and MongoDB:
 * see tests/README.md. Every document it writes is deleted after.
 */
describe("Unused names", () => {
  const created: string[] = [];
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

  before(() => {
    createTestApp(); // sets the test env (SERVER_DOMAIN, stores)
  });

  after(async () => {
    for (const id of created) {
      await deleteTestUser(id);
      await removeFromActivityTracking(id);
    }
  });

  /** A named owner no box is tracked for. */
  async function owner(fields: { createdate?: string; lastRouteRegistration?: string } = {}) {
    const id = generateTestUserId();
    created.push(id);
    await createTestUser(id); // its domainName is its id
    await updateFields(id, fields);
    return id;
  }

  it("releases a name held 90 days without a box, and keeps a younger one", async () => {
    const old = await owner({ createdate: ago(91) });
    const young = await owner({ createdate: ago(89) });
    const r = await runCleanup();
    expect(r.unused).to.include(old).and.not.include(young);
    expect(r.domains).to.include(old);
    expect(await getTestUserData(old)).to.equal(null);
    expect((await getTestUserData(young))?.domainName).to.equal(young);
  });

  it("starts the countdown of a name without a date instead of releasing it", async () => {
    const id = await owner();
    expect((await listUnusedNames()).find((u) => u.userId === id)?.releaseAt).to.equal(null);
    const r = await releaseUnused();
    expect(r.countdownStarted).to.be.at.least(1);
    expect(r.released).to.not.include(id);
    const start = Date.parse((await getTestUserData(id))!.createdate!);
    expect(Date.now() - start).to.be.lessThan(60_000);
    await releaseUnused(start + 89 * DAY);
    expect(await getTestUserData(id)).to.not.equal(null);
    expect((await releaseUnused(start + 90 * DAY)).released).to.include(id);
    expect(await getTestUserData(id)).to.equal(null);
  });

  it("an old name without a date is not released on first sight, whatever its last registration", async () => {
    const id = await owner({ lastRouteRegistration: ago(300) });
    expect((await releaseUnused()).released).to.not.include(id);
    expect((await getTestUserData(id))?.domainName).to.equal(id);
  });

  it("counts from the last registration when the activity entry was lost", async () => {
    const recent = await owner({ createdate: ago(200), lastRouteRegistration: ago(10) });
    const old = await owner({ createdate: ago(200), lastRouteRegistration: ago(95) });
    const { released } = await releaseUnused();
    expect(released).to.include(old).and.not.include(recent);
  });

  it("leaves a name whose box is tracked to the inactive cleanup", async () => {
    const id = await owner({ createdate: ago(200) });
    await updateActivityTracking(id);
    expect((await listUnusedNames()).map((u) => u.userId)).to.not.include(id);
    expect((await releaseUnused()).released).to.not.include(id);
  });

  it("does not delete a name whose box registered since it was listed", async () => {
    const id = await owner({ createdate: ago(200) });
    const read = (await getTestUserData(id))!;
    await updateLastRouteRegistration(id);
    expect(await deleteUnusedDomain(id, read)).to.equal(false);
    expect((await getTestUserData(id))?.domainName).to.equal(id);
  });

  it("dates a newly assigned name, not a re-post of the same one; a rename starts over", async () => {
    const id = generateTestUserId();
    created.push(id);
    await updateUserDomain(id, { domainName: id, publicKey: "k1" });
    expect(Date.now() - Date.parse((await getTestUserData(id))!.createdate!)).to.be.lessThan(60_000);
    const old = ago(50);
    await updateFields(id, { createdate: old });
    await updateUserDomain(id, { domainName: id, publicKey: "k2" });
    expect((await getTestUserData(id))?.createdate).to.equal(old);
    await updateUserDomain(id, { domainName: `${id}b` });
    expect((await getTestUserData(id))?.createdate).to.not.equal(old);
  });

  it("mesh-cli release shows the unused countdown", async () => {
    const id = await owner({ createdate: ago(80) });
    expect((await checkReleaseNow(id)).releaseIn).to.match(/^(9d 23h|10d 0h)$/);
  });
});
