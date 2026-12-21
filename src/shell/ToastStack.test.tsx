import { Button, Modal, PushMessage } from "@kleros/ui-components-library";
import { shortenAddress } from "@kleros/ui-components-library/kit";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { explorerTransactionUrl } from "../core/index.ts";
import { fillClasses, recolouringAround, ringClasses, stockRender, surfaceOf } from "../test/ui/libraryLook.tsx";
import { HeaderPopover } from "../ui/index.ts";
import { setHidden } from "../test/viewport.ts";
import { ToastStack } from "./ToastStack.tsx";
import { createToastStore, type ToastStore } from "./toastStore.ts";

const FAILED = { key: "switch-chain", variant: "error", title: "Failed to switch network. Please try again." } as const;

function Host({ store }: { store: ToastStore }) {
  return <ToastStack toasts={useSyncExternalStore(store.subscribe, store.list)} onClose={store.dismiss} />;
}

const HASH = `0x${"ab".repeat(32)}`;
const OUTCOME = {
  key: "send-1",
  variant: "success",
  title: "General Court on Ethereum",
  message: "Stake set.",
  transaction: { chainId: 1, hash: HASH },
} as const;

/** The toast whose title is `title`: the region's child around it. */
function toastTitled(title: string): HTMLElement {
  let node = screen.getByText(title);
  while (node.parentElement !== null && !node.parentElement.matches('[role="alert"],[role="status"]'))
    node = node.parentElement;
  return node;
}

/** A small toast and a toast with a message of each kind, pushed to one stack: each kind with its two toasts. */
function showEveryKind() {
  const store = createToastStore();
  render(<Host store={store} />);
  const kinds = ["success", "sync", "error"] as const;
  act(() => {
    for (const variant of kinds) {
      store.push({ key: `small-${variant}`, variant, title: `Small ${variant}.` });
      store.push({ ...OUTCOME, key: `message-${variant}`, variant, title: `With a message, ${variant}` }, 10_000);
    }
  });
  return kinds.map((variant) => ({
    variant,
    small: toastTitled(`Small ${variant}.`),
    message: toastTitled(`With a message, ${variant}`),
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setHidden(false);
  vi.useRealTimers();
});

describe("toasts", () => {
  it("show a pushed toast as one small message whose title is the whole sentence, in an alert region, with no close control", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(FAILED);
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(FAILED.title);
    expect(alert.querySelectorAll("h2")).toHaveLength(1);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("put a toast that is not an error in the status region", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push({ key: "sent", variant: "success", title: "Sent." });
    });
    expect(screen.getByRole("status").textContent).toBe("Sent.");
  });

  it("replace a toast pushed again with its key, and restart its time", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(FAILED);
    });
    act(() => {
      vi.advanceTimersByTime(2000);
      store.push(FAILED);
    });
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByRole("alert").textContent).toBe(FAILED.title);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("leave after 3 seconds and never show again", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(FAILED);
    });
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(store.list()).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(store.list()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("show a toast with a message under its title, with a close control named Close that closes it", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(OUTCOME, 10_000, { visibleOnly: true });
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(OUTCOME.title);
    expect(status.textContent).toContain(OUTCOME.message);
    act(() => {
      screen.getByRole("button", { name: "Close" }).click();
    });
    expect(store.list()).toEqual([]);
    expect(status.textContent).toBe("");
  });

  it("link the transaction to its explorer in a new tab, by its short hash, and show no link for a value that is not a hash", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(OUTCOME, 10_000);
    });
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe(explorerTransactionUrl(1, HASH));
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    // The kit link's own arrow is its last span, hidden by the link's class (CSS, which jsdom does not apply).
    expect(link.textContent?.replace(/\s*↗$/, "")).toBe("0xabab…abab");
    expect(link.lastElementChild?.tagName).toBe("SPAN");
    expect(link.className).toContain("[&>span:last-child]:hidden");
    expect(link.parentElement?.textContent?.replace(/\s*↗$/, "")).toBe(`Transaction ${shortenAddress(HASH)}`);
    // A Gnosis transaction links to Gnosis' explorer, not Ethereum's.
    act(() => {
      store.push({ ...OUTCOME, transaction: { chainId: 100, hash: HASH } }, 10_000);
    });
    const gnosis = screen.getByRole("link").getAttribute("href");
    expect(gnosis).toBe(explorerTransactionUrl(100, HASH));
    expect(gnosis).not.toBe(explorerTransactionUrl(1, HASH));
    act(() => {
      store.push({ ...OUTCOME, transaction: { chainId: 1, hash: "0x1234" } }, 10_000);
    });
    expect(screen.queryByRole("link")).toBeNull();
    // Nor the line around it: no lone "Transaction" label and no empty padded line under the message.
    const toast = toastTitled(OUTCOME.title);
    expect(toast.textContent).not.toContain("Transaction");
    expect(toast.querySelector(":scope > p")).toBeNull();
  });

  it("show every toast, small or with a message, on the library's own fill as one surface, with its kind's mark", () => {
    for (const { variant, small, message } of showEveryKind()) {
      const mark = stockRender(
        <PushMessage small variant={variant} title="" callback={() => undefined} />,
      ).querySelector("svg")?.outerHTML;
      for (const toast of [small, message]) {
        expect(fillClasses(toast)).toEqual(["bg-klerosUIComponentsPrimaryBlue"]);
        expect(toast.querySelector("svg")?.outerHTML).toBe(mark);
      }
      // The Transaction line is drawn on that fill, and so is PushMessage (the element whose child is the mark).
      const line = within(message).getByRole("link").closest("p") as Element;
      const pushMessage = message.querySelector("svg")?.parentElement ?? null;
      const surface = surfaceOf(line);
      const where = `the ${variant} message toast's Transaction line`;
      expect(surface?.classList.contains("bg-klerosUIComponentsPrimaryBlue"), `${where} on the fill`).toBe(true);
      expect(surface?.contains(pushMessage), `${where} with PushMessage`).toBe(true);
    }
  });

  it("show each toast's title and message with the classes a stock PushMessage of its kind gives them, nothing recolouring them", () => {
    for (const { variant, small, message } of showEveryKind()) {
      const stockSmall = stockRender(<PushMessage small variant={variant} title="Title" callback={() => undefined} />);
      const stockMessage = stockRender(
        <PushMessage variant={variant} title="Title" msg="Message" callback={() => undefined} />,
      );
      // Each toast's words, with the toast they belong to: a plain text colour around the toast is the page's.
      const words = [
        [`the small ${variant} toast's title`, small, small.querySelector("h2"), stockSmall.querySelector("h2")],
        [
          `the ${variant} message toast's title`,
          message,
          message.querySelector("h2"),
          stockMessage.querySelector("h2"),
        ],
        [
          `the ${variant} message toast's message`,
          message,
          message.querySelector("small"),
          stockMessage.querySelector("small"),
        ],
      ] as const;
      for (const [name, toast, shown, stock] of words) {
        expect(shown, name).not.toBeNull();
        expect(stock, `${name} in a stock PushMessage`).not.toBeNull();
        expect(shown?.className, name).toBe(stock?.className);
        expect(recolouringAround(shown as Element, toast), name).toEqual([]);
      }
    }
  });

  it("leave each toast's Close the browser's own focus ring, as the library ships it: no outline or ring class of the app's reaches it", () => {
    for (const { variant, message } of showEveryKind()) {
      const close = within(message).getByRole("button", { name: "Close" });
      expect(ringClasses(close), `the ${variant} message toast's Close`).toEqual([]);
    }
  });

  it("stay reachable over an open window: outside its aria-hidden, focus may reach their Close, which leaves it open", async () => {
    // The window's press handling runs on the real clock.
    vi.useRealTimers();
    const store = createToastStore();
    const onOpenChange = vi.fn();
    render(
      <>
        <Modal isOpen isDismissable onOpenChange={onOpenChange} ariaLabel="A window">
          <Button text="Inside" />
        </Modal>
        <Host store={store} />
      </>,
    );
    act(() => {
      store.push({ ...OUTCOME, variant: "error", message: "The transaction failed." }, 10_000);
    });
    // Roles under aria-hidden are not found: the toast and its Close are.
    const alert = screen.getByRole("alert");
    expect(alert.closest('[aria-hidden="true"]')).toBeNull();
    // The window's focus trap lets focus move to the toast's Close.
    const close = within(alert).getByRole("button", { name: "Close" });
    act(() => {
      close.focus();
    });
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(close);
    await userEvent.setup().click(close);
    expect(store.list()).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "A window" })).toBeDefined();
  });

  it("show over an open popover, above the z-index react-aria gives it, and their Close leaves it open", async () => {
    // The popover's press handling runs on the real clock.
    vi.useRealTimers();
    const store = createToastStore();
    const user = userEvent.setup();
    render(
      <>
        <HeaderPopover
          trigger={{ variant: "icon", label: "Open the popover", children: "Open" }}
          title="A popover"
          placement="end"
          width="w-80"
        >
          <Button text="Inside" />
        </HeaderPopover>
        <Host store={store} />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Open the popover" }));
    const popover = screen.getByRole("dialog", { name: "A popover" });
    act(() => {
      store.push(OUTCOME, 10_000);
    });
    // jsdom applies no Tailwind: the stack's z class is compared with the popover's inline z-index.
    const layer = popover.closest<HTMLElement>('[style*="z-index"]');
    const stack = screen.getByRole("status").parentElement as HTMLElement;
    const stackZ = Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(stack.className)?.[1]);
    expect(Number(layer?.style.zIndex)).toBeGreaterThan(0);
    expect(stackZ).toBeGreaterThan(Number(layer?.style.zIndex));
    await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Close" }));
    expect(store.list()).toEqual([]);
    expect(screen.getByRole("dialog", { name: "A popover" })).toBeDefined();
  });

  it("put an outcome that is an error in the alert region, on the library's own fill", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push({ ...OUTCOME, variant: "error", message: "The transaction failed." }, 10_000);
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("The transaction failed.");
    expect(fillClasses(alert)).toEqual(["bg-klerosUIComponentsPrimaryBlue"]);
  });

  it("count a visible-only toast's 10 seconds only while the page is visible", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      store.push(OUTCOME, 10_000, { visibleOnly: true });
    });
    act(() => {
      vi.advanceTimersByTime(4_000);
      setHidden(true);
      vi.advanceTimersByTime(60_000);
    });
    expect(store.list()).toHaveLength(1);
    act(() => {
      setHidden(false);
      vi.advanceTimersByTime(5_999);
    });
    expect(store.list()).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(store.list()).toEqual([]);
  });

  it("start a visible-only toast pushed while the page is hidden only when the page shows", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      setHidden(true);
      store.push(OUTCOME, 10_000, { visibleOnly: true });
      vi.advanceTimersByTime(30_000);
    });
    expect(store.list()).toHaveLength(1);
    act(() => {
      setHidden(false);
      vi.advanceTimersByTime(10_000);
    });
    expect(store.list()).toEqual([]);
  });

  it("count a toast pushed without visibleOnly while the page is hidden", () => {
    const store = createToastStore();
    render(<Host store={store} />);
    act(() => {
      setHidden(true);
      store.push(FAILED);
      vi.advanceTimersByTime(3_000);
    });
    expect(store.list()).toEqual([]);
  });
});
