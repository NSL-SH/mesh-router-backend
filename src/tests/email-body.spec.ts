import { expect } from "chai";
import request from "supertest";
import type express from "express";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId, signMessage } from "./test-helpers.js";

/** POST /email/send body size: large once authenticated, nowhere else. Needs Redis and MongoDB. */
describe("POST /email/send body size", () => {
  let app: express.Application;
  let credential: string;
  const id = generateTestUserId();
  const apiKey = process.env.SENDGRID_API_KEY;
  const mail = (size: number) => ({
    to: "a@example.test", subject: "s", text: "t", appName: "odoo",
    attachments: [{ filename: "a.pdf", content: "A".repeat(size), type: "application/pdf" }],
  });

  before(async () => {
    delete process.env.SENDGRID_API_KEY; // accepted but skipped: nothing leaves the test
    app = createTestApp();
    const { privateKey } = await createTestUser(id);
    credential = `${id}:${await signMessage(privateKey, id)}`;
  });
  after(async () => {
    if (apiKey !== undefined) process.env.SENDGRID_API_KEY = apiKey;
    await deleteTestUser(id);
  });

  const send = (auth: string, size: number) =>
    request(app).post("/email/send").set("Authorization", `Bearer ${auth}`).send(mail(size));

  it("takes a 13 MB body from an authenticated box", async () => {
    const res = await send(credential, 13 * 1024 * 1024);
    expect(res.status).to.equal(200);
    expect(res.body.skipped).to.equal(true);
  });

  it("answers 413 above the limit, which the gateway relies on", async () => {
    expect((await send(credential, 16 * 1024 * 1024)).status).to.equal(413);
  });

  it("answers 401 without parsing for a bad credential", async () => {
    // Malformed JSON would be a 400 if the body were read first.
    const res = await request(app).post("/email/send").set("Authorization", "Bearer nobody:sig")
      .set("Content-Type", "application/json").send("{nope");
    expect(res.status).to.equal(401);
  });

  it("still answers 400 when a field is missing", async () => {
    const res = await request(app).post("/email/send").set("Authorization", `Bearer ${credential}`).send({ to: "a@b.c" });
    expect(res.status).to.equal(400);
  });
});
