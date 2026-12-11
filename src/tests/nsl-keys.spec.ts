import { expect } from "chai";
import { generateKeyPair, sign, verifySignature } from "../library/KeyLib.js";
import { newOwnerKey, parseOwnerSecret } from "../nsl/keys.js";

/** The nsl CLI's owner key vs the backend's KeyLib: same keys, same signatures. No services. */
describe("nsl owner key", () => {
  it("24 words round-trip to the same key", async () => {
    const k = await newOwnerKey();
    expect(k.words.split(" ")).to.have.length(24);
    const back = await parseOwnerSecret(k.words);
    expect(back.pub).to.equal(k.pub);
    expect(back.priv).to.equal(k.priv);
  });

  it("words tolerate extra spaces, newlines and capitals", async () => {
    const k = await newOwnerKey();
    const messy = "  " + k.words.toUpperCase().split(" ").join("\n ") + "\n";
    expect((await parseOwnerSecret(messy)).pub).to.equal(k.pub);
  });

  it("its signatures verify with the backend's KeyLib", async () => {
    const k = await newOwnerKey();
    expect(await verifySignature(k.pub, await sign(k.priv, "userid"), "userid")).to.equal(true);
  });

  it("a dashboard-era base36 private key converts to words and back", async () => {
    const legacy = await generateKeyPair();
    const k = await parseOwnerSecret(legacy.priv);
    expect(k.pub).to.equal(legacy.pub);
    expect((await parseOwnerSecret(k.words)).priv).to.equal(legacy.priv);
  });

  it("rejects a wrong word count, a bad checksum, and a public key given as a private one", async () => {
    const k = await newOwnerKey();
    const words = k.words.split(" ");
    await parseOwnerSecret(words.slice(0, 23).join(" ")).then(() => expect.fail(), (e) => expect(e.message).to.match(/24 words/));
    const swapped = [words[1], words[0], ...words.slice(2)].join(" ");
    if (swapped !== k.words) {
      await parseOwnerSecret(swapped).then(
        (r) => expect(r.pub).to.not.equal(k.pub), // a swap can still pass the checksum, never as the same key
        (e) => expect(e.message).to.match(/not a valid key/),
      );
    }
    await parseOwnerSecret(k.pub).then(() => expect.fail(), (e) => expect(e.message).to.match(/64 bytes/));
  });
});
