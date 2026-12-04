import { act, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastStack } from "./ToastStack.tsx";
import { createToastStore, type ToastStore } from "./toastStore.ts";

const FAILED = { key: "switch-chain", variant: "error", title: "Failed to switch network. Please try again." } as const;

function Host({ store }: { store: ToastStore }) {
  return <ToastStack toasts={useSyncExternalStore(store.subscribe, store.list)} />;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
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
});
