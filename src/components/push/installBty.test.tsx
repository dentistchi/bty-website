import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import InstallBty from "./InstallBty";
import manifest from "@/app/manifest";
afterEach(() => vi.unstubAllEnvs());
describe("honest iPhone distribution and secondary Home Screen instructions", () => {
  it("does not invent a native download when no distribution URL is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_BTY_IOS_APP_URL", "");
    const html = renderToStaticMarkup(<InstallBty />);
    expect(html).toContain("hasn&#x27;t been added yet"); expect(html).not.toMatch(/href="https:\/\/(apps|testflight)\.apple\.com/);
    expect(html).toContain("different from downloading the iPhone app"); expect(html).toContain("Add to Home Screen");
  });
  it("only uses configured official App Store/TestFlight addresses", () => {
    vi.stubEnv("NEXT_PUBLIC_BTY_IOS_APP_URL", "https://evil.test/download");
    expect(renderToStaticMarkup(<InstallBty />)).not.toContain("evil.test");
    vi.stubEnv("NEXT_PUBLIC_BTY_IOS_APP_URL", "https://testflight.apple.com/j/EXAMPLE");
    expect(renderToStaticMarkup(<InstallBty locale="ko" />)).toContain('href="https://testflight.apple.com/j/EXAMPLE"');
  });
  it("manifest uses an app launch, a stable id and actual branded raster assets", () => {
    const m = manifest(); expect(m.display).toBe("standalone"); expect(m.start_url).toBe("/start"); expect(m.id).toBe("/");
    for (const icon of m.icons ?? []) expect(existsSync(resolve(process.cwd(), `public${icon.src}`))).toBe(true);
  });
});
