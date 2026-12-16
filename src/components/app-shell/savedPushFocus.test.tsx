/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import SavedForLater, { type SavedCapture } from "./SavedForLater";

const id = "12345678-1234-4123-8123-123456789abc";
const otherId = "87654321-1234-4123-8123-123456789abc";
const capture = (captureId: string): SavedCapture => ({ id: captureId, sourceType: "teams_message", previewText: `Saved ${captureId}`,
  sourceUrl: null, sourceMetadata: { tenant_id: "tenant", conversation_id: "shared-conversation" }, status: "captured",
  capturedAt: "2026-12-15T10:00:00Z", triageChoice: null, triagedAt: null });
afterEach(() => { cleanup();vi.unstubAllGlobals(); });

describe("saved notification ownership and exact focus", () => {
  it("expands the correct owned group and focuses the requested card without scheduling anything", async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true, items: [capture(otherId), capture(id)] }));vi.stubGlobal("fetch",fetch);
    render(<SavedForLater locale="en" focusRequest={{captureId:id,occurrence:1}}/>);
    await screen.findByTestId("saved-conversation-messages");
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.capture).toBe(id));
    expect(document.querySelectorAll('[data-focused="1"]')).toHaveLength(1);
    expect(fetch.mock.calls).toHaveLength(1);
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0]).toBe("/api/bty/action-capture/mine");
  });

  it.each([{items:[]}, {items:[capture(otherId)]}])("reports a removed or foreign target using only the owned list", async ({items}) => {
    const fetch = vi.fn(async () => Response.json({ ok: true, items }));vi.stubGlobal("fetch",fetch);
    render(<SavedForLater locale="en" focusRequest={{captureId:id,occurrence:1}}/>);
    expect(await screen.findByTestId("saved-target-unavailable")).toBeTruthy();
    expect(document.querySelector(`[data-capture="${id}"]`)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("defers target existence until the authenticated list resolves", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => { answer = resolve; })));
    render(<SavedForLater locale="en" focusRequest={{captureId:id,occurrence:1}}/>);
    expect(screen.queryByTestId("saved-target-unavailable")).toBeNull();
    expect(screen.getByTestId("saved-loading")).toBeTruthy();
    answer(Response.json({ ok:true,items:[capture(id)] }));
    await screen.findByTestId("saved-item");
    expect(screen.queryByTestId("saved-target-unavailable")).toBeNull();
  });
});
