/**
 * RFC 8291 §§3–4 / RFC 8188 aes128gcm, single final record. Server only.
 * https://www.rfc-editor.org/rfc/rfc8291.html
 *
 * Keys from the subscription are public material; WebCrypto validates the P-256 point again
 * before ECDH. Every production message gets a fresh ephemeral key pair and random salt.
 * VAPID signing is separate and must never reuse this ephemeral encryption key.
 */

const RECORD_SIZE = 4096;
const PAYLOAD_MAX = 3000;
const P256_PRIME = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
const P256_B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
const ZERO = BigInt(0);
const THREE = BigInt(3);
const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
  return out;
}

/** Copy to an ArrayBuffer-backed view, including when a caller provided a subarray. */
function bytes(input: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy.buffer;
}

function encodeBase64Url(input: Uint8Array): string {
  return btoa(String.fromCharCode(...input)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCanonical(raw: unknown, expectedLength: number): Uint8Array | null {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  if (raw.length !== Math.ceil(expectedLength * 4 / 3)) return null;
  try {
    const value = atob(raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - raw.length % 4) % 4));
    const decoded = Uint8Array.from(value, character => character.charCodeAt(0));
    // Re-encoding also rejects unused base64 trailing bits and padded aliases.
    return decoded.byteLength === expectedLength && encodeBase64Url(decoded) === raw ? decoded : null;
  } catch { return null; }
}

function number(input: Uint8Array): bigint {
  return BigInt(`0x${Array.from(input, octet => octet.toString(16).padStart(2, "0")).join("")}`);
}

function onP256Curve(point: Uint8Array): boolean {
  if (point.byteLength !== 65 || point[0] !== 4) return false;
  const x = number(point.subarray(1, 33));
  const y = number(point.subarray(33, 65));
  if (x >= P256_PRIME || y >= P256_PRIME) return false;
  const equation = (y * y - x * x * x + THREE * x - P256_B) % P256_PRIME;
  return equation === ZERO;
}

/** Canonical unpadded base64url, a real uncompressed P-256 point and exactly 16 auth bytes. */
export function validateWebPushKeys(p256dh: unknown, auth: unknown): boolean {
  const point = decodeCanonical(p256dh, 65);
  return point !== null && onP256Curve(point) && decodeCanonical(auth, 16) !== null;
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) }, key, length * 8,
  ));
}

export async function encryptWebPushPayload(input: {
  payload: Uint8Array;
  p256dh: string;
  auth: string;
  /** Deterministic inputs for a standards vector; production callers omit both. */
  salt?: Uint8Array;
  serverKeyPair?: CryptoKeyPair;
}): Promise<Uint8Array> {
  if (!(input.payload instanceof Uint8Array) || input.payload.byteLength > PAYLOAD_MAX) {
    throw new Error("invalid_push_payload");
  }
  if (!validateWebPushKeys(input.p256dh, input.auth)) throw new Error("invalid_web_push_keys");
  if (input.salt !== undefined && (!(input.salt instanceof Uint8Array) || input.salt.byteLength !== 16)) {
    throw new Error("invalid_push_salt");
  }
  const clientPublicBytes = decodeCanonical(input.p256dh, 65)!;
  const auth = decodeCanonical(input.auth, 16)!;
  const salt = input.salt ? new Uint8Array(input.salt) : crypto.getRandomValues(new Uint8Array(16));
  // Freeze the payload before the first await; callers cannot mutate the words being encrypted.
  const payload = new Uint8Array(input.payload);
  try {
    const clientPublic = await crypto.subtle.importKey(
      "raw", bytes(clientPublicBytes), { name: "ECDH", namedCurve: "P-256" }, false, [],
    );
    const server = input.serverKeyPair ?? await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
    );
    const serverPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", server.publicKey));
    if (!onP256Curve(serverPublicBytes)) throw new Error("invalid_server_key");
    const shared = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "ECDH", public: clientPublic }, server.privateKey, 256,
    ));
    // RFC 8291 §3.3: user-agent key first, application-server key second.
    const keyInfo = concat(encoder.encode("WebPush: info\0"), clientPublicBytes, serverPublicBytes);
    const ikm = await hkdf(shared, auth, keyInfo, 32);
    const cek = await hkdf(ikm, salt, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(ikm, salt, encoder.encode("Content-Encoding: nonce\0"), 12);
    const aes = await crypto.subtle.importKey("raw", bytes(cek), "AES-GCM", false, ["encrypt"]);
    // This is the sole record, so sequence-number XOR is zero. 0x02 marks the final record.
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bytes(nonce), tagLength: 128 }, aes, bytes(concat(payload, new Uint8Array([2]))),
    ));
    const header = new Uint8Array(86);
    header.set(salt, 0);
    new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
    header[20] = serverPublicBytes.byteLength;
    header.set(serverPublicBytes, 21);
    return concat(header, ciphertext);
  } catch {
    // Neither raw keys nor provider-specific exceptions are allowed to reach API logs.
    throw new Error("push_encryption_failed");
  }
}
