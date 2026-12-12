import { expect } from "chai";
import { canonical, fromMongo, toMongo } from "../store/convert.js";
import { closeMongo, isMongoConfigured, nslRouterCollection } from "../store/mongo.js";
import {
  DELETE_FIELD, DomainNameTakenError, findAll, findByDomainName, findById, findByMailConfirmHash, findDnsLive,
  removeDoc, setMerge, updateFields,
} from "../store/NslRouterStore.js";

/**
 * The MongoDB mirror's conversions (no services needed) and the STORE=mongo reads and
 * writes (need a throwaway MongoDB):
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

describe("store: STORE=mongo reads", function () {
  let before_store: string | undefined;
  before(async function () {
    if (!isMongoConfigured()) this.skip();
    before_store = process.env.STORE;
    process.env.STORE = "mongo";
    await closeMongo(); // reconnect: the indexes of STORE=mongo are made on connect
    const col = await nslRouterCollection();
    await col.deleteMany({});
    await col.insertMany([
      toMongo("u-alice", { domainName: "alice", publicKey: "pa", dns: { live: true } }),
      toMongo("u-bob", { domainName: "bob", publicKey: "pb", mail: { target: "b@x.test", state: "pending", confirmHash: "h1" } }),
      toMongo("u-none", { publicKey: "pn" }),
    ]);
  });

  after(async () => {
    if (before_store === undefined) delete process.env.STORE; else process.env.STORE = before_store;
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

describe("store: STORE=mongo writes keep Firestore's semantics", function () {
  let before_store: string | undefined;
  const ids = ["w-a", "w-b", "w-missing"];
  before(async function () {
    if (!isMongoConfigured()) this.skip();
    before_store = process.env.STORE;
    process.env.STORE = "mongo";
    await closeMongo(); // reconnect: the indexes of STORE=mongo are made on connect
    await (await nslRouterCollection()).deleteMany({ _id: { $in: ids } });
  });

  after(async () => {
    if (isMongoConfigured()) {
      await (await nslRouterCollection()).deleteMany({ _id: { $in: ids } });
      await closeMongo();
    }
    if (before_store === undefined) delete process.env.STORE; else process.env.STORE = before_store;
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

  it("updateFields fails on a missing document, like Firestore", async () => {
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
