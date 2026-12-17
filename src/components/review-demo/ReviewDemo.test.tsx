/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReviewDemo from "./ReviewDemo";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the App Review Demo", () => {
  it("opens sample requests, records only explicit actions, and keeps a single trimmed reply", () => {
    const fetch = vi.fn(() => { throw new Error("The demo must run without a network."); });
    vi.stubGlobal("fetch", fetch);
    const storage = vi.spyOn(Storage.prototype, "setItem");
    render(<ReviewDemo locale="en" />);

    expect(screen.getByRole("heading", { name: "Today", level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Open announcement.*Confirm the team huddle/ }));
    expect(screen.getByRole("heading", { name: "Confirm the team huddle" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(within(screen.getByRole("article", { name: "Confirm the team huddle" })).getByText("Acknowledgment required")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Open announcement.*Confirm the team huddle/ }));
    fireEvent.click(screen.getByRole("button", { name: "I acknowledge" }));
    expect(screen.getByRole("status").textContent).toBe("Acknowledged");
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    fireEvent.click(screen.getByRole("button", { name: /Open announcement.*Share handoff feedback/ }));
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Submit response" });
    const answer = screen.getByRole("textbox", { name: "Your response" });
    fireEvent.change(answer, { target: { value: "    " } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(answer, { target: { value: "  Include the due time.  " } });
    fireEvent.click(submit);
    expect(screen.getAllByText("Include the due time.")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Response submitted");
    expect(screen.queryByRole("button", { name: "Submit response" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(screen.getAllByText("Completed")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Learn" }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.click(screen.getByRole("button", { name: /Open announcement.*Share handoff feedback/ }));
    expect(screen.getAllByText("Include the due time.")).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  });

  it("lets reviewers read the training, retry an incorrect answer and revisit the completed lesson", () => {
    const fetch = vi.fn(() => { throw new Error("The demo must run without a network."); });
    vi.stubGlobal("fetch", fetch);
    const { unmount } = render(<ReviewDemo locale="en" />);
    fireEvent.click(screen.getByRole("button", { name: "Learn" }));
    fireEvent.click(screen.getByRole("button", { name: "Open training" }));
    const check = screen.getByRole<HTMLButtonElement>("button", { name: "Check answer" });
    expect(check.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Assume the next shift will figure it out." }));
    fireEvent.click(check);
    expect(screen.getByRole("alert").textContent).toContain("Try again");
    expect(screen.queryByText("Sample training completed")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Confirm who owns the task and when it is due." }));
    fireEvent.click(check);
    expect(screen.getByRole("status").textContent).toContain("Sample training completed");
    fireEvent.click(screen.getByRole("button", { name: "Back to Learn" }));
    fireEvent.click(screen.getByRole("button", { name: "Review training" }));
    expect(screen.getByRole("status").textContent).toContain("Sample training completed");
    expect(screen.getByRole<HTMLAnchorElement>("link", { name: "Exit demo" }).getAttribute("href")).toBe("/en/bty/login");
    expect(fetch).not.toHaveBeenCalled();

    unmount();
    render(<ReviewDemo locale="en" />);
    fireEvent.click(screen.getByRole("button", { name: "Learn" }));
    expect(screen.getByRole("button", { name: "Open training" })).toBeTruthy();
    expect(screen.queryByText("Sample training completed")).toBeNull();
  });
});
