import { expect } from "chai";
import request from "supertest";
import type express from "express";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId, signMessage } from "./test-helpers.js";
import { setMerge, checkStoreConfig } from "../store/NslRouterStore.js";

/** GET /user/email answers the record's own email (no Firebase since 3.0.0). Needs Redis and MongoDB. */
describe("GET /user/email from the record", () => {
  let app: express.Application;
  const created: string[] = [];
  before(() => { app = createTestApp(); });
  after(async () => { for (const id of created) await deleteTestUser(id); });

  it("answers the record's email", async () => {
    const id = generateTestUserId();
    created.push(id);
    const { privateKey } = await createTestUser(id);
    await setMerge(id, { email: "owner@example.test" });
    const res = await request(app).get(`/user/email/${id}/${await signMessage(privateKey, id)}`);
    expect(res.status).to.equal(200);
    expect(res.body).to.deep.equal({ email: "owner@example.test" });
  });

  it("a record with no email answers 404", async () => {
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
    const otherId = generateTestUserId();
    created.push(otherId);
    const other = await createTestUser(otherId);
    const res = await request(app).get(`/user/email/${id}/${await signMessage(other.privateKey, id)}`);
    expect(res.status).to.equal(401);
  });
});

describe("store: startup check", () => {
  let env: { STORE?: string; MONGO_URL?: string };
  beforeEach(() => { env = { STORE: process.env.STORE, MONGO_URL: process.env.MONGO_URL }; });
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it("refuses a 2.x STORE=firestore", () => {
    process.env.STORE = "firestore";
    process.env.MONGO_URL = "mongodb://127.0.0.1:1";
    expect(() => checkStoreConfig()).to.throw(/Firestore is no longer supported/);
  });

  it("refuses a start without MONGO_URL", () => {
    delete process.env.STORE;
    delete process.env.MONGO_URL;
    expect(() => checkStoreConfig()).to.throw(/MONGO_URL is required/);
  });

  it("accepts MONGO_URL with STORE unset or mongo", () => {
    process.env.MONGO_URL = "mongodb://127.0.0.1:1";
    delete process.env.STORE;
    expect(() => checkStoreConfig()).to.not.throw();
    process.env.STORE = "mongo";
    expect(() => checkStoreConfig()).to.not.throw();
  });
});
