import { expect } from "chai";
import { closeMongo, isMongoConfigured, nslRouterCollection, type MongoNslRouterDoc } from "../store/mongo.js";
import { previewPurge, purge } from "../store/purge.js";

/** `mesh-cli purge` (store/purge.ts). Needs MongoDB (a throwaway one: see tests/README.md). */
describe("store: purge", function () {
  const ids = ["p-full", "p-released", "p-emptyname", "p-keyonly", "p-nokey", "p-otheruid"];
  const doc = (id: string, data: Record<string, unknown>): MongoNslRouterDoc => ({ ...data, _id: id });
  const get = async (id: string) => (await nslRouterCollection()).findOne({ _id: id });

  before(async function () {
    if (!isMongoConfigured()) this.skip();
    await closeMongo();
    const col = await nslRouterCollection();
    await col.deleteMany({ _id: { $in: ids } });
    await col.insertMany([
      doc("p-full", { domainName: "pfull", publicKey: "k1", email: "a@x.test", ownerUid: "p-full", serverDomain: "x.test", _mirroredAt: new Date(), dns: { live: true } }),
      doc("p-released", { email: "b@x.test", ownerUid: "p-released", lastRouteRegistration: "t", _mirroredAt: new Date() }),
      doc("p-emptyname", { domainName: "", serverDomain: "x.test" }),
      doc("p-keyonly", { publicKey: "k2", serverDomain: "x.test" }),
      doc("p-nokey", { domainName: "pnokey" }),
      doc("p-otheruid", { domainName: "pother", publicKey: "k3", ownerUid: "someone-else" }),
    ]);
  });

  after(async () => {
    if (isMongoConfigured()) await (await nslRouterCollection()).deleteMany({ _id: { $in: ids } });
    await closeMongo();
  });

  it("previews without changing anything", async () => {
    const r = await previewPurge();
    expect(r.recordIds).to.include.members(["p-released", "p-emptyname"]);
    expect(r.recordIds).to.not.include.members(["p-full", "p-keyonly", "p-nokey", "p-otheruid"]);
    expect(await get("p-released")).to.not.equal(null);
    expect((await get("p-full"))?.ownerUid).to.equal("p-full");
  });

  it("removes dead records and fields, and keeps the rest", async () => {
    await purge();
    expect(await get("p-released")).to.equal(null);
    expect(await get("p-emptyname")).to.equal(null);
    expect(await get("p-full")).to.deep.equal({ _id: "p-full", domainName: "pfull", publicKey: "k1", email: "a@x.test", dns: { live: true } });
    expect(await get("p-keyonly")).to.deep.equal({ _id: "p-keyonly", publicKey: "k2" }); // an owner that has not chosen a name yet
    expect(await get("p-nokey")).to.deep.equal({ _id: "p-nokey", domainName: "pnokey" });
    expect((await get("p-otheruid"))?.ownerUid).to.equal("someone-else");
  });

  it("has nothing left to do the second time", async () => {
    const r = await purge();
    expect(r.records).to.equal(0);
    expect(Object.values(r.fields)).to.deep.equal([0, 0, 0]);
  });
});
