import { expect } from "chai";
import { closeMongo, fromMongo, isMongoConfigured, nslRouterCollection, type MongoNslRouterDoc } from "../store/mongo.js";
import {
  DELETE_FIELD, DomainNameTakenError, findAll, findByDomainName, findById, findByMailConfirmHash, findDnsLive,
  removeDoc, setMerge, updateFields,
} from "../store/NslRouterStore.js";

/**
 * The store's reads and writes (NslRouterStore.ts) against a throwaway MongoDB:
 *
 *   docker run -d --name store-mongo -p 127.0.0.1:27018:27017 mongo:8.0
 *   pnpm build && MONGO_URL=mongodb://127.0.0.1:27018 MONGO_DB=store-test npx mocha --exit dist/tests/store.spec.js
 */

const doc = (id: string, data: Record<string, unknown>): MongoNslRouterDoc => ({ ...data, _id: id });

describe("store: fromMongo", () => {
  it("drops the id and the 2.x mirror bookkeeping", () => {
    expect(fromMongo({ _id: "u", _mirroredAt: new Date(), domainName: "bob" })).to.deep.equal({ domainName: "bob" });
  });
});

describe("store: reads", function () {
  before(async function () {
    if (!isMongoConfigured()) this.skip();
    await closeMongo(); // reconnect: the indexes are made on connect
    const col = await nslRouterCollection();
    await col.deleteMany({ _id: { $in: ["u-alice", "u-bob", "u-none"] } });
    await col.insertMany([
      doc("u-alice", { domainName: "alice", publicKey: "pa", dns: { live: true } }),
      doc("u-bob", { domainName: "bob", publicKey: "pb", mail: { target: "b@x.test", state: "pending", confirmHash: "h1" } }),
      doc("u-none", { publicKey: "pn" }),
    ]);
  });

  after(async () => {
    if (isMongoConfigured()) await (await nslRouterCollection()).deleteMany({ _id: { $in: ["u-alice", "u-bob", "u-none"] } });
  });

  it("findById", async () => {
    expect((await findById("u-alice"))?.domainName).to.equal("alice");
    expect(await findById("nobody")).to.equal(null);
  });

  it("findByDomainName", async () => {
    expect((await findByDomainName("bob"))?.id).to.equal("u-bob");
    expect(await findByDomainName("carol")).to.equal(null);
  });

  it("findByDomainName uses the unique index, not a collection scan", async () => {
    const plan = await (await nslRouterCollection()).find({ domainName: { $eq: "bob", $type: "string" } }).explain("queryPlanner");
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).to.include("domainName_unique").and.not.include("COLLSCAN");
  });

  it("findAll", async () => {
    expect((await findAll()).map((d) => d.id)).to.include.members(["u-alice", "u-bob", "u-none"]);
  });

  it("findDnsLive", async () => {
    const live = (await findDnsLive()).map((d) => d.id);
    expect(live).to.include("u-alice");
    expect(live).to.not.include.members(["u-bob", "u-none"]);
  });

  it("findByMailConfirmHash", async () => {
    expect((await findByMailConfirmHash("h1"))?.data.domainName).to.equal("bob");
    expect(await findByMailConfirmHash("nope")).to.equal(null);
  });
});

describe("store: writes", function () {
  const ids = ["w-a", "w-b", "w-missing"];
  before(async function () {
    if (!isMongoConfigured()) this.skip();
    await closeMongo(); // reconnect: the indexes are made on connect
    await (await nslRouterCollection()).deleteMany({ _id: { $in: ids } });
  });

  after(async () => {
    if (isMongoConfigured()) {
      await (await nslRouterCollection()).deleteMany({ _id: { $in: ids } });
      await closeMongo();
    }
  });

  it("setMerge creates, then merges nested objects field by field", async () => {
    await setMerge("w-a", { domainName: "wa", dns: { live: true, force: "gateway" } });
    await setMerge("w-a", { publicKey: "pk", dns: { caaAccounts: ["x"] } });
    expect(await findById("w-a")).to.deep.equal({
      domainName: "wa", publicKey: "pk", dns: { live: true, force: "gateway", caaAccounts: ["x"] },
    });
  });

  it("updateFields: dotted paths, DELETE_FIELD removes", async () => {
    await updateFields("w-a", { "dns.force": DELETE_FIELD, "dns.hostForce.immich": "gateway", lastRouteRegistration: "t" });
    const d = await findById("w-a");
    expect(d?.dns).to.deep.equal({ live: true, caaAccounts: ["x"], hostForce: { immich: "gateway" } });
    expect(d?.lastRouteRegistration).to.equal("t");
  });

  it("updateFields fails on a missing document", async () => {
    let err: Error | null = null;
    try { await updateFields("w-missing", { a: 1 }); } catch (e) { err = e as Error; }
    expect(err).to.be.instanceOf(Error);
    expect(await findById("w-missing")).to.equal(null);
  });

  it("a name held by another document is refused (unique index)", async () => {
    await setMerge("w-b", { publicKey: "pb" });
    let err: unknown = null;
    try { await setMerge("w-b", { domainName: "wa" }); } catch (e) { err = e; }
    expect(err).to.be.instanceOf(DomainNameTakenError);
    // several documents without a name are fine
    await updateFields("w-a", { domainName: DELETE_FIELD });
    expect((await findById("w-a"))?.domainName).to.equal(undefined);
  });

  it("removeDoc deletes, and is a no-op on a missing id", async () => {
    await removeDoc("w-a");
    await removeDoc("w-missing");
    expect(await findById("w-a")).to.equal(null);
  });
});
