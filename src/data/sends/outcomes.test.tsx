import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { JUROR, OTHER } from "../../core/testing/staking-fixture.ts";
import {
  deliver,
  dismissResult,
  startSend,
  useSendOrigin,
  useSendToasts,
  type SendEntry,
  type SendSubject,
} from "./outcomes.ts";

const SUBJECT: SendSubject = { chainId: 1, account: JUROR, court: 7n };

function setup(subject: SendSubject | undefined = SUBJECT) {
  const toasts: SendEntry[] = [];
  renderHook(() => {
    useSendToasts((entry) => {
      toasts.push(entry);
    });
  });
  const view = renderHook(({ shown }: { shown: SendSubject | undefined }) => useSendOrigin(shown), {
    initialProps: { shown: subject },
  });
  const start = () => {
    let id = "";
    act(() => {
      id = startSend({
        family: "stake",
        origin: view.result.current.origin,
        ...SUBJECT,
        label: "General Court",
        value: 1n,
      });
    });
    return id;
  };
  return { toasts, view, start };
}

describe("the sends' outcome store", () => {
  it("keeps one entry per press, each with its own id", () => {
    const { view, start } = setup();
    const first = start();
    const second = start();
    expect(first).not.toBe(second);
    expect(view.result.current.entries.map((entry) => entry.id)).toEqual([first, second]);
  });

  it("decides the delivery at each result: on the surface while it shows the send's subject, as a toast after it left", () => {
    const { toasts, view, start } = setup();
    const id = start();
    act(() => {
      deliver(id, { code: "timeout-request" }, { account: JUROR });
    });
    expect(view.result.current.entries[0]?.result).toMatchObject({ code: "timeout-request", delivery: "origin" });
    expect(toasts).toEqual([]);
    view.unmount();
    act(() => {
      deliver(id, { code: "late-waiting" }, { account: JUROR, hash: `0x${"1".repeat(64)}` });
    });
    expect(toasts.map((entry) => [entry.id, entry.result?.code, entry.result?.delivery])).toEqual([
      [id, "late-waiting", "toast"],
    ]);
  });

  it("delivers as a toast when the surface presents another account, and marks a result the wallet shows another account for", () => {
    const { toasts, view, start } = setup();
    const id = start();
    view.rerender({ shown: { ...SUBJECT, account: OTHER } });
    act(() => {
      deliver(id, { code: "applied" }, { account: OTHER });
    });
    expect(view.result.current.entries).toEqual([]);
    expect(toasts[0]?.result).toMatchObject({ code: "applied", delivery: "toast", otherAccount: true });
  });

  it("never shows a result again on a surface that comes back to the subject after the result went to a toast", () => {
    const { toasts, view, start } = setup();
    const id = start();
    view.rerender({ shown: { ...SUBJECT, account: OTHER } });
    act(() => {
      deliver(id, { code: "rejected" }, { account: OTHER });
    });
    view.rerender({ shown: SUBJECT });
    expect(toasts).toHaveLength(1);
    expect(view.result.current.entries).toEqual([]);
    act(() => {
      deliver(id, { code: "applied" }, { account: JUROR });
    });
    expect(view.result.current.entries[0]?.result).toMatchObject({ code: "applied", delivery: "origin" });
    expect(toasts).toHaveLength(1);
  });

  it("closes a result on its surface, and shows a later result of the same send again", () => {
    const { view, start } = setup();
    const id = start();
    act(() => {
      deliver(id, { code: "pending-hash" }, { account: JUROR });
      dismissResult(id);
    });
    expect(view.result.current.entries[0]?.result?.dismissed).toBe(true);
    act(() => {
      deliver(id, { code: "applied" }, { account: JUROR });
    });
    expect(view.result.current.entries[0]?.result).toMatchObject({ code: "applied", dismissed: false });
  });
});
