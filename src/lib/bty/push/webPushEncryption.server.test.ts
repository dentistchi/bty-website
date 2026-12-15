import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDecipheriv, createECDH, hkdfSync, webcrypto } from "node:crypto";
import { encryptWebPushPayload, validateWebPushKeys } from "./webPushEncryption.server";

/** Public interoperability vector, RFC 8291 §5 and Appendix A (not a live subscription). */
const VECTOR = {
  plaintext: "When I grow up, I want to be a watermelon",
  serverPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  clientPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  clientPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml"
    + "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT"
    + "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const decode = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));
const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
const text = (value: string) => new TextEncoder().encode(value);

beforeAll(() => vi.stubGlobal("crypto", webcrypto));
afterAll(() => vi.unstubAllGlobals());

async function serverVectorKeyPair(): Promise<CryptoKeyPair> {
  const publicBytes = decode(VECTOR.serverPublic);
  const publicKey = await crypto.subtle.importKey("raw", publicBytes, { name: "ECDH", namedCurve: "P-256" }, true, []);
  const privateKey = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256", d: VECTOR.serverPrivate,
    x: encode(publicBytes.subarray(1, 33)), y: encode(publicBytes.subarray(33, 65)), ext: true,
  }, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { publicKey, privateKey };
}

/** Independently receive with Node crypto primitives, not the encryption helper's HKDF code. */
function receive(body: Uint8Array, privateKey = VECTOR.clientPrivate, auth = VECTOR.auth): Uint8Array {
  const input = Buffer.from(body);
  if (input.readUInt32BE(16) !== 4096 || input[20] !== 65) throw new Error("invalid_header");
  const serverPublic = input.subarray(21, 86);
  const client = createECDH("prime256v1");
  client.setPrivateKey(Buffer.from(privateKey, "base64url"));
  const shared = client.computeSecret(serverPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), client.getPublicKey(), serverPublic]);
  const ikm = hkdfSync("sha256", shared, Buffer.from(auth, "base64url"), keyInfo, 32);
  const cek = hkdfSync("sha256", Buffer.from(ikm), input.subarray(0, 16), Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfSync("sha256", Buffer.from(ikm), input.subarray(0, 16), Buffer.from("Content-Encoding: nonce\0"), 12);
  const encrypted = input.subarray(86);
  const decipher = createDecipheriv("aes-128-gcm", Buffer.from(cek), Buffer.from(nonce));
  decipher.setAuthTag(encrypted.subarray(-16));
  const result = Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]);
  if (result[result.byteLength - 1] !== 2) throw new Error("invalid_final_record");
  return new Uint8Array(result.subarray(0, -1));
}

describe("RFC 8291 single-record Web Push encryption", () => {
  it("matches every byte of the published section 5 vector", async () => {
    const body = await encryptWebPushPayload({
      payload: text(VECTOR.plaintext), p256dh: VECTOR.clientPublic, auth: VECTOR.auth,
      salt: decode(VECTOR.salt), serverKeyPair: await serverVectorKeyPair(),
    });
    // Compare the actual published body bytes: header86 + plaintext41 + delimiter1 + tag16.
    expect(body.byteLength).toBe(144);
    expect(encode(body)).toBe(VECTOR.body);
    expect(new TextDecoder().decode(receive(body))).toBe(VECTOR.plaintext);
  });

  it("uses fresh salt and ephemeral server public keys for production calls", async () => {
    const input = { payload: text('{"title":"BTY","data":{"notificationId":"example"}}'), p256dh: VECTOR.clientPublic, auth: VECTOR.auth };
    const first = await encryptWebPushPayload(input);
    const second = await encryptWebPushPayload(input);
    expect(first.subarray(0, 16)).not.toEqual(second.subarray(0, 16));
    expect(first.subarray(21, 86)).not.toEqual(second.subarray(21, 86));
    expect(first).not.toEqual(second);
    expect(receive(first)).toEqual(input.payload);
    expect(receive(second)).toEqual(input.payload);
    expect(new DataView(first.buffer, first.byteOffset).getUint32(16, false)).toBe(4096);
    expect(first[20]).toBe(65);
    expect(first[21]).toBe(4);
  });

  it.each(["", "새 알림이 있습니다. 📨", "x".repeat(3000)])("round-trips one final record of %s", async payload => {
    const bytes = text(payload);
    const body = await encryptWebPushPayload({ payload: bytes, p256dh: VECTOR.clientPublic, auth: VECTOR.auth });
    expect(receive(body)).toEqual(bytes);
    expect(body.byteLength).toBe(86 + bytes.byteLength + 1 + 16);
    expect(body.byteLength).toBeLessThan(4096);
  });

  it("rejects oversized plaintext and invalid salt before cryptographic work", async () => {
    const base = { p256dh: VECTOR.clientPublic, auth: VECTOR.auth };
    await expect(encryptWebPushPayload({ ...base, payload: new Uint8Array(3001) })).rejects.toThrow("invalid_push_payload");
    for (const size of [0, 15, 17, 100]) {
      await expect(encryptWebPushPayload({ ...base, payload: text("BTY"), salt: new Uint8Array(size) })).rejects.toThrow("invalid_push_salt");
    }
  });

  it("freezes subarray payloads before asynchronous cryptographic work", async () => {
    const surrounding = text("prefix:original:suffix");
    const payload = surrounding.subarray(7, 15);
    const pending = encryptWebPushPayload({ payload, p256dh: VECTOR.clientPublic, auth: VECTOR.auth });
    payload.fill(0);
    const body = await pending;
    expect(new TextDecoder().decode(receive(body))).toBe("original");
  });

  it("detects changed ciphertext, salt and recipient authentication data", async () => {
    const body = await encryptWebPushPayload({ payload: text("BTY"), p256dh: VECTOR.clientPublic, auth: VECTOR.auth });
    for (const position of [0, 90, body.byteLength - 1]) {
      const changed = new Uint8Array(body);
      changed[position] ^= 1;
      expect(() => receive(changed)).toThrow();
    }
    expect(() => receive(body, VECTOR.clientPrivate, encode(new Uint8Array(16)))).toThrow();
    const otherClient = createECDH("prime256v1");
    otherClient.generateKeys();
    expect(() => receive(body, otherClient.getPrivateKey().toString("base64url"))).toThrow();
  });

  it("refuses unsuitable server keys without exposing key data in the error", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-384" }, true, ["deriveBits"]);
    await expect(encryptWebPushPayload({ payload: text("BTY"), p256dh: VECTOR.clientPublic, auth: VECTOR.auth, serverKeyPair: pair }))
      .rejects.toThrow(/^push_encryption_failed$/);
  });
});

describe("subscription key validation", () => {
  it("accepts canonical base64url and a real uncompressed P-256 point", () => {
    expect(validateWebPushKeys(VECTOR.clientPublic, VECTOR.auth)).toBe(true);
    expect(validateWebPushKeys(VECTOR.serverPublic, VECTOR.auth)).toBe(true);
  });

  it.each([
    [null, VECTOR.auth], [VECTOR.clientPublic, null], ["", VECTOR.auth],
    [VECTOR.clientPublic + "=", VECTOR.auth], [VECTOR.clientPublic, VECTOR.auth + "=="],
    [" " + VECTOR.clientPublic, VECTOR.auth], [VECTOR.clientPublic, VECTOR.auth + "\n"],
    [VECTOR.clientPublic.replace(/_/g, "/"), VECTOR.auth],
    [VECTOR.clientPublic, VECTOR.auth.slice(0, -1) + "h"], // Same bytes, non-canonical unused base64 bits.
    [VECTOR.clientPublic, encode(new Uint8Array(15))], [VECTOR.clientPublic, encode(new Uint8Array(17))],
    [encode(new Uint8Array(65)), VECTOR.auth],
    [encode(new Uint8Array([4, ...new Uint8Array(64)])), VECTOR.auth],
    [encode(new Uint8Array([4, ...new Uint8Array(64).fill(255)])), VECTOR.auth],
    [VECTOR.clientPublic.slice(0, -1), VECTOR.auth],
  ])("refuses malformed, aliased or off-curve material", (p256dh, auth) => {
    expect(validateWebPushKeys(p256dh, auth)).toBe(false);
  });

  it("rejects an invalid curve point before attempting to encrypt", async () => {
    const badPoint = encode(new Uint8Array([4, ...new Uint8Array(64)]));
    await expect(encryptWebPushPayload({ payload: text("BTY"), p256dh: badPoint, auth: VECTOR.auth })).rejects.toThrow(/^invalid_web_push_keys$/);
  });
});
