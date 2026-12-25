import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainName } from "../core/index.ts";
import { JUROR, OTHER } from "../core/testing/staking-fixture.ts";
import { deliverAtlas, startAtlasPress } from "../data/sends/atlasOutcomes.ts";
import { deliver, startSend } from "../data/sends/outcomes.ts";
import { fillClasses, stockRender } from "../test/ui/libraryLook.tsx";
import { setHidden } from "../test/viewport.ts";
import { ToastHost, useAtlasResultToasts } from "./ToastHost.tsx";
import { ToastStack } from "./ToastStack.tsx";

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
    expect(status.textContent).toContain("Stake set. The stake in General Court is now 1,500\u00A0PNK.");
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
    expect(screen.getByRole("alert").textContent).toContain("The transaction failed. It did not change your stake.");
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
      vi.advanceTimersByTime(9_999);
    });
    expect(screen.getByRole("status").textContent).toContain("You rejected the request in your wallet.");
    act(() => {
      vi.advanceTimersByTime(1);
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

/** The frame's part: the Atlas results of the account the wallet shows. */
function AtlasToasts({ account }: { readonly account: string }) {
  useAtlasResultToasts(account);
  return null;
}

/** An Atlas press whose view is not mounted, settled at once with `line`, so its line is a toast. */
function atlasResult(line: { readonly tone: "success" | "warning" | "error"; readonly text: string }) {
  const id = startAtlasPress({ account: JUROR, label: "sign-in", origin: "gone" });
  if (id === undefined) throw new Error("A press of the account is still running.");
  deliverAtlas(id, line, JUROR);
}

describe("ToastHost's Atlas result toasts", () => {
  it("shows each press's line as a small toast of its tone, with no close control", () => {
    render(
      <ToastHost>
        <AtlasToasts account={JUROR} />
      </ToastHost>,
    );
    act(() => {
      atlasResult({ tone: "error", text: "You rejected the request in your wallet." });
      atlasResult({ tone: "warning", text: "Couldn't confirm unsubscribe." });
      atlasResult({ tone: "success", text: "You have been unsubscribed from email notifications." });
    });
    const alert = screen.getByRole("alert");
    const status = screen.getByRole("status");
    expect([...alert.children].map((toast) => toast.textContent)).toEqual(["You rejected the request in your wallet."]);
    expect([...status.children].map((toast) => toast.textContent)).toEqual([
      "Couldn't confirm unsubscribe.",
      "You have been unsubscribed from email notifications.",
    ]);
    expect(within(alert).queryByRole("button")).toBeNull();
    expect(within(status).queryByRole("button")).toBeNull();
    const sync = stockRender(<ToastStack toasts={[{ key: "sync", variant: "sync", title: "Sync" }]} />);
    expect(status.querySelector("svg")?.outerHTML).toBe(sync.querySelector("svg")?.outerHTML);
  });

  it("shows Atlas's words whole in a small toast, a run with no space breaking anywhere", () => {
    render(
      <ToastHost>
        <AtlasToasts account={JUROR} />
      </ToastHost>,
    );
    const words = "Refused".padEnd(200, "x");
    act(() => {
      atlasResult({ tone: "error", text: words });
    });
    const toast = screen.getByRole("alert").firstElementChild;
    expect(toast?.textContent).toBe(words);
    expect(toast?.classList.contains("wrap-anywhere")).toBe(true);
  });

  it("counts an Atlas toast's 10 seconds only while the page is visible", () => {
    render(
      <ToastHost>
        <AtlasToasts account={JUROR} />
      </ToastHost>,
    );
    act(() => {
      atlasResult({ tone: "error", text: "Failed to sign in" });
    });
    act(() => {
      setHidden(true);
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole("alert").textContent).toBe("Failed to sign in");
    act(() => {
      setHidden(false);
      vi.advanceTimersByTime(9_999);
    });
    expect(screen.getByRole("alert").textContent).toBe("Failed to sign in");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("alert").textContent).toBe("");
  });
});
