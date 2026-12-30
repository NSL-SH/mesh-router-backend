import { expect } from "chai";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createTestApp } from "./test-app.js";
import { createTestUser, deleteTestUser, generateTestUserId } from "./test-helpers.js";
import { deleteUserDomain, zoneRemovalsDone } from "../services/Domain.js";

/**
 * zoneRemovalsDone() (services/Domain.ts): a mesh-cli command must not exit before the zones
 * of the names it released are gone. A slow stand-in for the PowerDNS API; needs Redis and MongoDB.
 */
describe("Zone removals", () => {
  const env = { url: process.env.PDNS_API_URL, key: process.env.PDNS_API_KEY, ns: process.env.DNS_NS_HOSTS, gw: process.env.DNS_GATEWAY_IPS };
  const deleted: string[] = [];
  let server: http.Server;
  let id: string;

  before(async () => {
    createTestApp();
    server = http.createServer((req, res) => {
      setTimeout(() => {
        const zone = decodeURIComponent(req.url!.split("/").pop()!);
        if (req.method === "DELETE") deleted.push(zone);
        res.statusCode = req.method === "GET" ? (zone.startsWith(id) ? 200 : 404) : 204;
        res.end(res.statusCode === 200 ? JSON.stringify({ name: zone, rrsets: [] }) : "");
      }, 100);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    id = generateTestUserId();
    await createTestUser(id);
    process.env.PDNS_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.PDNS_API_KEY = "test";
    process.env.DNS_NS_HOSTS = "ns1.test.example.com";
    process.env.DNS_GATEWAY_IPS = "192.0.2.1";
  });

  after(async () => {
    const back = { PDNS_API_URL: env.url, PDNS_API_KEY: env.key, DNS_NS_HOSTS: env.ns, DNS_GATEWAY_IPS: env.gw };
    for (const [k, v] of Object.entries(back)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await deleteTestUser(id);
    server.close();
  });

  it("waits for the zone of a released name to be deleted", async () => {
    await deleteUserDomain(id);
    expect(deleted).to.deep.equal([]); // the release itself does not wait
    await zoneRemovalsDone();
    expect(deleted).to.deep.equal([`${id}.test.example.com.`]);
  });
});
