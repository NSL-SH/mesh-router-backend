import { expect } from "chai";
import request from "supertest";
import type express from "express";
import { createTestApp } from "./test-app.js";
import {
  TEST_SERVER_DOMAIN, createTestUser, deleteTestUser, generateTestUserId, getTestUserData,
} from "./test-helpers.js";
import { generateKeyPair, sign } from "../library/KeyLib.js";
import { buildOwnerPayload, ownerIdFor } from "../library/OwnerMessage.js";

/**
 * Owner API (services/OwnerAPI.ts). Like api.spec.ts it needs Redis and the Firebase
 * test project: see tests/README.md. Every document it writes is deleted after.
 */
describe("Owner API", () => {
  let app: express.Application;
  const created: string[] = [];

  before(() => {
    app = createTestApp();
  });

  after(async () => {
    for (const id of created) await deleteTestUser(id);
  });

  async function signed(priv: string, fields: Parameters<typeof buildOwnerPayload>[0], priv2?: string) {
    const payload = buildOwnerPayload(fields);
    return { payload, sig: await sign(priv, payload), ...(priv2 ? { sig2: await sign(priv2, payload) } : {}) };
  }

  async function claimNew(domain = generateTestUserId()) {
    const k = await generateKeyPair();
    const userid = ownerIdFor(k.pub);
    created.push(userid);
    const body = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain, pubkey: k.pub });
    const res = await request(app).post("/owner/v1/claim").send(body);
    return { k, userid, domain, body, res };
  }

  describe("claim", () => {
    it("claims a free name under the id derived from the key", async () => {
      const { res, userid, domain, k } = await claimNew();
      expect(res.status).to.equal(201);
      expect(res.body).to.include({ userid, domainName: domain, serverDomain: TEST_SERVER_DOMAIN, created: true });
      expect(userid).to.match(/^k[0-9a-z]{24}$/);
      const doc = await getTestUserData(userid);
      expect(doc).to.include({ domainName: domain, publicKey: k.pub, claimedVia: "owner-api" });
    });

    it("the box's PROVIDER_STR signature (sign(userid)) works on the claimed id", async () => {
      const { userid, k } = await claimNew();
      const res = await request(app).get(`/verify/${userid}/${await sign(k.priv, userid)}`);
      expect(res.body.domainName).to.be.a("string");
    });

    it("rejects a replayed request", async () => {
      const { body } = await claimNew();
      const again = await request(app).post("/owner/v1/claim").send(body);
      expect(again.status).to.equal(409);
    });

    it("same key, same name, fresh request = 200 no-op", async () => {
      const { k, domain } = await claimNew();
      const body = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain, pubkey: k.pub });
      const res = await request(app).post("/owner/v1/claim").send(body);
      expect(res.status).to.equal(200);
      expect(res.body.created).to.equal(false);
    });

    it("refuses a name already taken", async () => {
      const { domain } = await claimNew();
      const { res } = await claimNew(domain);
      expect(res.status).to.equal(409);
    });

    it("refuses a signature by another key", async () => {
      const k = await generateKeyPair();
      const other = await generateKeyPair();
      const payload = buildOwnerPayload({ action: "claim", server: TEST_SERVER_DOMAIN, domain: generateTestUserId(), pubkey: k.pub });
      const res = await request(app).post("/owner/v1/claim").send({ payload, sig: await sign(other.priv, payload) });
      expect(res.status).to.equal(401);
    });

    it("refuses a payload for another server, or too old", async () => {
      const k = await generateKeyPair();
      const domain = generateTestUserId();
      const wrongServer = await signed(k.priv, { action: "claim", server: "nsl.sh", domain, pubkey: k.pub });
      expect((await request(app).post("/owner/v1/claim").send(wrongServer)).status).to.equal(400);
      const old = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain, pubkey: k.pub, ts: Math.floor(Date.now() / 1000) - 3600 });
      expect((await request(app).post("/owner/v1/claim").send(old)).status).to.equal(401);
    });

    it("never accepts a PROVIDER_STR as an owner request", async () => {
      const { userid, k } = await claimNew();
      const res = await request(app).post("/owner/v1/release").send({ payload: userid, sig: await sign(k.priv, userid) });
      expect(res.status).to.equal(400);
    });
  });

  describe("rotate", () => {
    it("moves the owner to a new key; the old PROVIDER_STR stops verifying, the new one works", async () => {
      const { k, userid } = await claimNew();
      const next = await generateKeyPair();
      const body = await signed(k.priv, { action: "rotate", server: TEST_SERVER_DOMAIN, userid, newPubkey: next.pub }, next.priv);
      const res = await request(app).post("/owner/v1/rotate").send(body);
      expect(res.status).to.equal(200);
      expect((await getTestUserData(userid))?.publicKey).to.equal(next.pub);

      const oldStr = await request(app).get(`/verify/${userid}/${await sign(k.priv, userid)}`);
      expect(oldStr.body.valid).to.equal(false);
      const newStr = await request(app).get(`/verify/${userid}/${await sign(next.priv, userid)}`);
      expect(newStr.body.domainName).to.be.a("string");
    });

    it("needs the new key's signature too", async () => {
      const { k, userid } = await claimNew();
      const next = await generateKeyPair();
      const body = await signed(k.priv, { action: "rotate", server: TEST_SERVER_DOMAIN, userid, newPubkey: next.pub }, k.priv);
      expect((await request(app).post("/owner/v1/rotate").send(body)).status).to.equal(401);
    });

    it("works for an owner that predates the owner API (dashboard document)", async () => {
      const userid = generateTestUserId();
      created.push(userid);
      const legacy = await createTestUser(userid);
      const next = await generateKeyPair();
      const body = await signed(legacy.privateKey, { action: "rotate", server: TEST_SERVER_DOMAIN, userid, newPubkey: next.pub }, next.priv);
      expect((await request(app).post("/owner/v1/rotate").send(body)).status).to.equal(200);
    });
  });

  describe("release", () => {
    it("frees the name", async () => {
      const { k, userid, domain } = await claimNew();
      const body = await signed(k.priv, { action: "release", server: TEST_SERVER_DOMAIN, userid });
      const res = await request(app).post("/owner/v1/release").send(body);
      expect(res.status).to.equal(200);
      expect(res.body.released).to.equal(domain);
      expect((await getTestUserData(userid))?.domainName).to.equal(undefined);
      expect((await request(app).get(`/available/${domain}`)).body.available).to.equal(true);
    });

    it("refuses another key", async () => {
      const { userid } = await claimNew();
      const other = await generateKeyPair();
      const body = await signed(other.priv, { action: "release", server: TEST_SERVER_DOMAIN, userid });
      expect((await request(app).post("/owner/v1/release").send(body)).status).to.equal(401);
    });
  });
});
