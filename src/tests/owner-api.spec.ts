import { expect } from "chai";
import request from "supertest";
import type express from "express";
import { createTestApp } from "./test-app.js";
import {
  TEST_SERVER_DOMAIN, createTestUser, deleteTestUser, generateTestUserId, getTestUserData,
} from "./test-helpers.js";
import { generateKeyPair, sign } from "../library/KeyLib.js";
import { buildOwnerPayload } from "../library/OwnerMessage.js";

/**
 * Owner API (services/OwnerAPI.ts). Like api.spec.ts it needs Redis and MongoDB:
 * see tests/README.md. Every document it writes is deleted after.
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
    const body = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain, pubkey: k.pub });
    const res = await request(app).post("/owner/v1/claim").send(body);
    const userid: string = res.body?.userid;
    if (userid) created.push(userid);
    return { k, userid, domain, body, res };
  }

  describe("claim", () => {
    it("claims a free name under a new random id", async () => {
      const { res, userid, domain, k } = await claimNew();
      expect(res.status).to.equal(201);
      expect(res.body).to.include({ userid, domainName: domain, serverDomain: TEST_SERVER_DOMAIN, created: true });
      expect(userid).to.match(/^k[0-9a-z]{20,26}$/);
      expect((await claimNew()).userid).to.not.equal(userid);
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

    it("same key, same name, fresh request = 200 no-op under the same id", async () => {
      const { k, domain, userid } = await claimNew();
      const body = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain, pubkey: k.pub });
      const res = await request(app).post("/owner/v1/claim").send(body);
      expect(res.status).to.equal(200);
      expect(res.body).to.include({ created: false, userid });
    });

    it("one name per key: the same key cannot claim a second name", async () => {
      const { k } = await claimNew();
      const body = await signed(k.priv, { action: "claim", server: TEST_SERVER_DOMAIN, domain: generateTestUserId(), pubkey: k.pub });
      const res = await request(app).post("/owner/v1/claim").send(body);
      expect(res.status).to.equal(409);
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

  describe("lookup by key", () => {
    it("finds the owner id and name a key holds", async () => {
      const { k, userid, domain } = await claimNew();
      const res = await request(app).get(`/owner/v1/key/${k.pub}`);
      expect(res.status).to.equal(200);
      expect(res.body.owners).to.deep.equal([{ userid, domainName: domain }]);
    });

    it("an unknown key holds nothing; garbage is refused", async () => {
      const k = await generateKeyPair();
      expect((await request(app).get(`/owner/v1/key/${k.pub}`)).body.owners).to.deep.equal([]);
      expect((await request(app).get("/owner/v1/key/not-a-key")).status).to.equal(400);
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

      // the id stays; the new key finds it, the old one finds nothing
      expect((await request(app).get(`/owner/v1/key/${next.pub}`)).body.owners[0].userid).to.equal(userid);
      expect((await request(app).get(`/owner/v1/key/${k.pub}`)).body.owners).to.deep.equal([]);
    });

    it("refuses a new key that another owner already holds", async () => {
      const a = await claimNew();
      const b = await claimNew();
      const body = await signed(a.k.priv, { action: "rotate", server: TEST_SERVER_DOMAIN, userid: a.userid, newPubkey: b.k.pub }, b.k.priv);
      expect((await request(app).post("/owner/v1/rotate").send(body)).status).to.equal(409);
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
