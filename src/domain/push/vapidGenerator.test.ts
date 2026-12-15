import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

describe("operator VAPID generation", () => {
  it("creates a restricted server file, prints only the public key, and refuses to overwrite", () => {
    const temporary = mkdtempSync(join(tmpdir(), "bty-push-key-test-"));
    try {
      const file = join(temporary, "test-server.env");
      const args = ["scripts/generate-push-vapid.mjs", "--output", file, "--subject", "https://arena.btydaily.com"];
      const generated = spawnSync(process.execPath, args, { encoding: "utf8" });
      expect(generated.status).toBe(0);
      const contents = readFileSync(file, "utf8");
      const privateKey = contents.match(/^VAPID_PRIVATE_KEY=(.+)$/m)![1];
      const publicKey = contents.match(/^VAPID_PUBLIC_KEY=(.+)$/m)![1];
      expect(Buffer.from(privateKey, "base64url")).toHaveLength(32);
      expect(Buffer.from(publicKey, "base64url")).toHaveLength(65);
      expect(generated.stdout).not.toContain(privateKey);
      expect(generated.stderr).not.toContain(privateKey);
      expect(JSON.parse(generated.stdout)).toEqual({ file, publicKey });
      expect(statSync(file).mode & 0o077).toBe(0);
      expect(spawnSync(process.execPath, args, { encoding: "utf8" }).status).not.toBe(0);
      expect(readFileSync(file, "utf8")).toBe(contents);
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  });
});
