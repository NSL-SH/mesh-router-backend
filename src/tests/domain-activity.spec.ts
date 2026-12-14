import { describe, it } from "mocha";
import { expect } from "chai";
import { activityStatus } from "../services/DomainActivity.js";

const NOW = Date.parse("2026-12-14T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 60 * 60 * 1000;
const D = 24 * H;

describe("DomainActivity.activityStatus", () => {
  it("is online within the threshold, with the whole window left", () => {
    const s = activityStatus(ago(60 * 1000), NOW, 30);
    expect(s.online).to.equal(true);
    expect(s.releaseIn).to.equal("29d 23h");
  });

  it("is offline after 660 s without a registration", () => {
    expect(activityStatus(ago(661 * 1000), NOW, 30).online).to.equal(false);
  });

  it("counts the release down from the last registration", () => {
    const s = activityStatus(ago(29 * D + 2 * H), NOW, 30);
    expect(s.releaseIn).to.equal("22h");
    expect(s.releaseInMs).to.equal(22 * H);
  });

  it("is due now with no registration, or past the window", () => {
    expect(activityStatus(null, NOW, 30)).to.deep.equal({ online: false, releaseIn: "0h", releaseInMs: 0 });
    expect(activityStatus(ago(40 * D), NOW, 30).releaseInMs).to.equal(0);
  });
});
