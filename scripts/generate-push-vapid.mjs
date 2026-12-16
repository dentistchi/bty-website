import { generateKeyPairSync } from "node:crypto";
import { openSync, writeFileSync, closeSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const values = new Map();
for (let i = 0; i < args.length; i += 2) {
  if (!["--output", "--subject"].includes(args[i]) || !args[i + 1] || values.has(args[i])) {
    throw new Error("Use --output <new-server-env-file> --subject <mailto-or-https-contact>");
  }
  values.set(args[i], args[i + 1]);
}
const output = values.get("--output");
const subject = values.get("--subject");
if (!output || !subject || /\s/.test(subject)) throw new Error("An output file and contact URI are required");
const contact = new URL(subject);
if (!(contact.protocol === "mailto:" && contact.pathname || contact.protocol === "https:" && !contact.username && !contact.password)) {
  throw new Error("The contact must be a mailto or HTTPS URI");
}
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const key = privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(key.x, "base64url"), Buffer.from(key.y, "base64url")]).toString("base64url");
// Exclusive create protects an existing deployment's key and subscription continuity.
const file = resolve(output);
const descriptor = openSync(file, "wx", 0o600);
try {
  writeFileSync(descriptor, `VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${key.d}\nVAPID_SUBJECT=${subject}\n`);
} finally { closeSync(descriptor); }
// The private key stays in the restricted file. Never put it in terminal output or client vars.
process.stdout.write(`${JSON.stringify({ file, publicKey })}\n`);
