import { expect } from "chai";
import { canonical, fromMongo, toMongo } from "../store/convert.js";
import { closeMongo, isMongoConfigured, nslRouterCollection } from "../store/mongo.js";
import { findAll, findByDomainName, findById, findByMailConfirmHash, findDnsLive } from "../store/NslRouterStore.js";

/**
 * The MongoDB mirror's conversions (no services needed) and the STORE_READ=mongo read
 * side (needs a throwaway MongoDB):
 *
 *   docker run -d --name store-mongo -p 127.0.0.1:27018:27017 mongo:8.0
 *   pnpm build && MONGO_URL=mongodb://127.0.0.1:27018 MONGO_DB=store-test npx mocha --exit dist/tests/store-mirror.spec.js
 */

// what a Firestore Timestamp looks like to the conversion
const ts = (iso: string) => ({ seconds: Date.parse(iso) / 1000, nanoseconds: 0, toDate: () => new Date(iso) });

describe("store: Firestore ↔ MongoDB conversion", () => {
  it("keeps the id, plain fields and nested objects", () => {
    const doc = toMongo("uid1", { domainName: "alice", publicKey: "k", dns: { live: true, caaAccounts: ["a"] } });
    expect(doc._id).to.equal("uid1");
    expect(doc.domainName).to.equal("alice");
    expect(doc.dns).to.deep.equal({ live: true, caaAccounts: ["a"] });
    expect(doc._mirroredAt).to.be.instanceOf(Date);
  });

  it("turns Firestore Timestamps into Dates, at any depth", () => {
    const doc = toMongo("u", { createdate: ts("2026-01-02T03:04:05.000Z"), meta: { at: ts("2026-02-01T00:00:00.000Z") } });
    expect(doc.createdate).to.be.instanceOf(Date);
    expect((doc.createdate as Date).toISOString()).to.equal("2026-01-02T03:04:05.000Z");
    expect(((doc.meta as Record<string, unknown>).at as Date).toISOString()).to.equal("2026-02-01T00:00:00.000Z");
  });

  it("fromMongo drops the bookkeeping fields", () => {
    const data = fromMongo(toMongo("u", { domainName: "bob" }));
    expect(data).to.deep.equal({ domainName: "bob" });
  });

  it("canonical: same data compares equal across stores, key order and Timestamp vs Date", () => {
    const firestore = { b: 1, a: { y: 2, x: ts("2026-03-03T00:00:00.000Z") } };
    const mongo = toMongo("id", { a: { x: ts("2026-03-03T00:00:00.000Z"), y: 2 }, b: 1 });
    expect(canonical(firestore)).to.equal(canonical(mongo));
  });

  it("canonical: a changed or removed field differs", () => {
    expect(canonical({ a: 1, b: 2 })).to.not.equal(canonical(toMongo("id", { a: 1 })));
    expect(canonical({ a: 1 })).to.not.equal(canonical(toMongo("id", { a: 2 })));
  });
});

describe("store: STORE_READ=mongo reads", function () {
  before(async function () {
    if (!isMongoConfigured()) this.skip();
    process.env.STORE_READ = "mongo";
    const col = await nslRouterCollection();
    await col.deleteMany({});
    await col.insertMany([
      toMongo("u-alice", { domainName: "alice", publicKey: "pa", dns: { live: true } }),
      toMongo("u-bob", { domainName: "bob", publicKey: "pb", mail: { target: "b@x.test", state: "pending", confirmHash: "h1" } }),
      toMongo("u-none", { publicKey: "pn" }),
    ]);
  });

  after(async () => {
    delete process.env.STORE_READ;
    if (isMongoConfigured()) {
      await (await nslRouterCollection()).deleteMany({});
      await closeMongo();
    }
  });

  it("findById", async () => {
    expect((await findById("u-alice"))?.domainName).to.equal("alice");
    expect(await findById("nobody")).to.equal(null);
  });

  it("findByDomainName", async () => {
    expect((await findByDomainName("bob"))?.id).to.equal("u-bob");
    expect(await findByDomainName("carol")).to.equal(null);
  });

  it("findAll", async () => {
    expect((await findAll()).map((d) => d.id).sort()).to.deep.equal(["u-alice", "u-bob", "u-none"]);
  });

  it("findDnsLive", async () => {
    expect((await findDnsLive()).map((d) => d.id)).to.deep.equal(["u-alice"]);
  });

  it("findByMailConfirmHash", async () => {
    expect((await findByMailConfirmHash("h1"))?.data.domainName).to.equal("bob");
    expect(await findByMailConfirmHash("nope")).to.equal(null);
  });
});
