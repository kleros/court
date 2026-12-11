import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainName } from "../core/index.ts";
import { JUROR, OTHER } from "../core/testing/staking-fixture.ts";
import { deliver, startSend } from "../data/sends/outcomes.ts";
import { fillClasses, stockRender } from "../test/ui/libraryLook.tsx";
import { ToastStack } from "../ui/index.ts";
import { ToastHost } from "./ToastHost.tsx";

const HASH = `0x${"ab".repeat(32)}` as const;

/** A press whose surface is not mounted, so each of its results is a toast. */
const press = () =>
  startSend({
    family: "stake",
    origin: "gone",
    chainId: 1,
    account: JUROR,
    court: 7n,
    label: "General Court",
    value: 1500n * 10n ** 18n,
    base: 0n,
  });

/** Sets document.hidden as a browser does when the tab is left, and tells the page. */
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setHidden(false);
  vi.useRealTimers();
});

describe("ToastHost's outcome toasts", () => {
  it("shows a result whose surface is gone under its court and chain, with its words and its transaction link", () => {
    render(<ToastHost />);
    act(() => {
      deliver(press(), { code: "applied" }, { account: JUROR, hash: HASH });
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(`General Court on ${chainName(1)}`);
    expect(status.textContent).toContain("Stake set. Your stake in General Court is now 1,500 PNK.");
    expect(screen.getByRole("link").getAttribute("href")).toContain(HASH);
  });

  it("replaces a press's toast with its later result, keeps another press's, and puts errors in the alert region", () => {
    render(<ToastHost />);
    const first = press();
    const second = press();
    act(() => {
      deliver(first, { code: "pending-hash" }, { account: JUROR, hash: HASH });
      deliver(second, { code: "rejected" }, { account: JUROR });
    });
    act(() => {
      deliver(first, { code: "reverted" }, { account: JUROR, hash: HASH });
    });
    expect(screen.getByRole("alert").textContent).toContain("The transaction failed on the network.");
    expect(screen.getByRole("status").textContent).toContain("You rejected the request in your wallet.");
    expect(screen.getByRole("status").textContent).not.toContain("The result is not known yet.");
  });

  it("names the send's account in the label when the wallet showed another one", () => {
    render(<ToastHost />);
    act(() => {
      deliver(press(), { code: "applied" }, { account: OTHER, hash: HASH });
    });
    expect(screen.getByRole("status").textContent).toContain(`General Court on ${chainName(1)}, account 0x0000…11ce`);
  });

  it("shows a warning result in the status region as a sync toast, on the library's own fill", () => {
    render(<ToastHost />);
    act(() => {
      deliver(press(), { code: "pending-hash" }, { account: JUROR, hash: HASH });
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("The result is not known yet.");
    expect(fillClasses(status)).toEqual(["bg-klerosUIComponentsPrimaryBlue"]);
    const sync = stockRender(
      <ToastStack toasts={[{ key: "sync", variant: "sync", title: "Sync", message: "Sync." }]} />,
    );
    expect(status.querySelector("svg")?.outerHTML).toBe(sync.querySelector("svg")?.outerHTML);
  });

  it("counts an outcome toast's 10 seconds only while the page is visible", () => {
    render(<ToastHost />);
    act(() => {
      deliver(press(), { code: "rejected" }, { account: JUROR });
    });
    act(() => {
      setHidden(true);
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole("status").textContent).toContain("You rejected the request in your wallet.");
    act(() => {
      setHidden(false);
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("closes an outcome toast after 10 seconds", () => {
    render(<ToastHost />);
    act(() => {
      deliver(press(), { code: "rejected" }, { account: JUROR });
    });
    act(() => {
      vi.advanceTimersByTime(9_999);
    });
    expect(screen.getByRole("status").textContent).not.toBe("");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
