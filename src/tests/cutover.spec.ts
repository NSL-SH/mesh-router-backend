import { expect } from "chai";
import request from "supertest";
import type express from "express";
import { getFirestore } from "firebase-admin/firestore";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId, signMessage, sleep } from "./test-helpers.js";
import { getMongoDb, isMongoConfigured, type MongoNslRouterDoc } from "../store/mongo.js";
import { setMerge } from "../store/NslRouterStore.js";
import {
  fullSyncToFirestore, mongoMirrorIdle, setMongoMirrorTargets, startMongoMirror, stopMongoMirror,
} from "../store/MongoMirror.js";
import { NSL_ROUTER_COLLECTION } from "../DataBaseDTO/DataBaseNSLRouter.js";

/**
 * The cutover kit: the record's own email on GET /user/email, and the reverse mirror
 * (MongoDB → Firestore, the way back from STORE=mongo).
 *
 * The mirror runs between two collections of their own (never nsl-router): a MongoDB
 * one and a Firestore one in the Firebase test project. Needs MONGO_URL on a replica
 * set (change streams), e.g.
 *
 *   docker run -d --name store-mongo -p 127.0.0.1:27018:27017 mongo:8.0 --replSet rs0
 *   docker exec store-mongo mongosh --eval 'rs.initiate()'
 *   STORE=mongo MONGO_URL='mongodb://127.0.0.1:27018/?directConnection=true' npx mocha --exit dist/tests/cutover.spec.js
 */

const FS_TEST = "nsl-router-mirror-test";
const MONGO_TEST = "nsl-router-mirror-test";

async function srcCol() {
  return (await getMongoDb()).collection<MongoNslRouterDoc>(MONGO_TEST);
}

async function fsDoc(id: string) {
  const snap = await getFirestore().collection(FS_TEST).doc(id).get();
  return snap.exists ? snap.data() : undefined;
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) {
    await sleep(200);
    v = await read();
  }
  return v;
}

describe("cutover: GET /user/email from the record", () => {
  let app: express.Application;
  const created: string[] = [];
  before(() => { app = createTestApp(); });
  after(async () => { for (const id of created) await deleteTestUser(id); });

  it("answers the record's email without asking Firebase", async () => {
    const id = generateTestUserId();
    created.push(id);
    const { privateKey } = await createTestUser(id);
    await setMerge(id, { email: "owner@example.test" });
    const res = await request(app).get(`/user/email/${id}/${await signMessage(privateKey, id)}`);
    expect(res.status).to.equal(200);
    expect(res.body).to.deep.equal({ email: "owner@example.test" });
  });

  it("a record with no email and no Firebase user answers 404", async () => {
    const id = generateTestUserId();
    created.push(id);
    const { privateKey } = await createTestUser(id);
    const res = await request(app).get(`/user/email/${id}/${await signMessage(privateKey, id)}`);
    expect(res.status).to.equal(404);
  });

  it("still needs the signature", async () => {
    const id = generateTestUserId();
    created.push(id);
    await createTestUser(id);
    await setMerge(id, { email: "owner@example.test" });
    const other = await createTestUser(generateTestUserId());
    const res = await request(app).get(`/user/email/${id}/${await signMessage(other.privateKey, id)}`);
    expect(res.status).to.equal(401);
  });
});

describe("cutover: MongoDB → Firestore mirror", function () {
  this.timeout(60_000);
  let storeBefore: string | undefined;

  before(async function () {
    if (!isMongoConfigured()) this.skip();
    createTestApp(); // Firebase
    storeBefore = process.env.STORE;
    process.env.STORE = "mongo";
    setMongoMirrorTargets(FS_TEST, srcCol);
    await (await srcCol()).deleteMany({});
    const refs = await getFirestore().collection(FS_TEST).listDocuments();
    for (const r of refs) await r.delete();
  });

  after(async () => {
    await stopMongoMirror();
    setMongoMirrorTargets(NSL_ROUTER_COLLECTION);
    if (storeBefore === undefined) delete process.env.STORE; else process.env.STORE = storeBefore;
    if (!isMongoConfigured()) return;
    await (await srcCol()).deleteMany({});
    for (const r of await getFirestore().collection(FS_TEST).listDocuments()) await r.delete();
  });

  it("full sync: copies every document (Dates as Timestamps, no bookkeeping) and removes the stale ones", async () => {
    await getFirestore().collection(FS_TEST).doc("stale").set({ domainName: "gone" });
    await (await srcCol()).insertMany([
      { _id: "a", domainName: "alice", publicKey: "pa", dns: { live: true }, _mirroredAt: new Date() },
      { _id: "b", domainName: "bob", publicKey: "pb", createdate: new Date("2026-01-02T03:04:05.000Z") },
    ]);
    const r = await fullSyncToFirestore();
    expect(r).to.deep.equal({ copied: 2, removed: 1 });
    expect(await fsDoc("a")).to.deep.equal({ domainName: "alice", publicKey: "pa", dns: { live: true } });
    const b = await fsDoc("b");
    expect((b?.createdate as { toDate(): Date }).toDate().toISOString()).to.equal("2026-01-02T03:04:05.000Z");
    expect(await fsDoc("stale")).to.equal(undefined);
  });

  it("an empty MongoDB never empties Firestore", async () => {
    const col = await srcCol();
    const saved = await col.find({}).toArray();
    await col.deleteMany({});
    let err: unknown;
    try { await fullSyncToFirestore(); } catch (e) { err = e; }
    expect(String(err)).to.match(/refusing to empty Firestore/);
    expect(await fsDoc("a")).to.not.equal(undefined);
    await col.insertMany(saved);
  });

  it("live: inserts, updates (fields removed too) and deletes reach Firestore", async () => {
    startMongoMirror();
    const col = await srcCol();
    await col.insertOne({ _id: "c", domainName: "carol", publicKey: "pc", mail: { target: "c@x.test", state: "pending" } });
    expect(await until(() => fsDoc("c"), (d) => !!d)).to.include({ domainName: "carol" });

    await col.updateOne({ _id: "c" }, { $set: { "mail.state": "active", email: "carol@x.test" }, $unset: { publicKey: "" } });
    const c = await until(() => fsDoc("c"), (d) => (d?.mail as { state?: string } | undefined)?.state === "active");
    expect(c).to.deep.equal({ domainName: "carol", mail: { target: "c@x.test", state: "active" }, email: "carol@x.test" });

    await col.deleteOne({ _id: "a" });
    expect(await until(() => fsDoc("a"), (d) => d === undefined)).to.equal(undefined);
    await mongoMirrorIdle();
  });

  it("after a restart the full sync catches up on what changed while it was off", async () => {
    await stopMongoMirror();
    const col = await srcCol();
    await col.updateOne({ _id: "b" }, { $set: { domainName: "bobby" } });
    await col.insertOne({ _id: "d", domainName: "dave", publicKey: "pd" });
    startMongoMirror();
    expect(await until(() => fsDoc("d"), (d) => !!d)).to.include({ domainName: "dave" });
    expect(await fsDoc("b")).to.include({ domainName: "bobby" });
  });
});
