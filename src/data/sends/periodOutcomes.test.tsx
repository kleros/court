import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { A, B } from "../../test/case/caseWorld.ts";
import { txHash } from "../../test/data/stakeServices.tsx";
import {
  deliverPeriod,
  dismissPeriodResult,
  reportPeriod,
  startPeriod,
  usePeriodOutcomes,
  usePeriodToasts,
  type PeriodResultCode,
  type PeriodResultEntry,
} from "./periodOutcomes.ts";

type Subject = Parameters<typeof startPeriod>[0];

let cases = 0n;
/** A case of its own for each test, because the presses are kept for the document. */
const newCase = (): Subject => ({ chainId: 1, account: A, disputeId: (cases += 1n) });

const card = (subject: Subject) =>
  renderHook(({ chainId, account, disputeId }: Subject) => usePeriodOutcomes(chainId, account, disputeId), {
    initialProps: subject,
  });
type Card = ReturnType<typeof card>;

const codes = (view: Card) => view.result.current.results.map(({ result }) => result.code);
function press(subject: Subject): string {
  let id = "";
  act(() => {
    id = startPeriod(subject);
  });
  return id;
}
const deliver = (id: string, code: PeriodResultCode) =>
  act(() => {
    deliverPeriod(id, code, A);
  });

/** The toasts from now on. */
function toasts() {
  const shown: PeriodResultEntry[] = [];
  const show = (entry: PeriodResultEntry) => void shown.push(entry);
  const dismiss = () => undefined;
  renderHook(() => {
    usePeriodToasts(show, dismiss);
  });
  return shown;
}

describe("where the result of a press shows", () => {
  it("is the case's card while it is on screen, with the press's progress before it", () => {
    const subject = newCase();
    const seen = toasts();
    const view = card(subject);
    expect(view.result.current).toEqual({ running: undefined, results: [] });
    const id = press(subject);
    expect(view.result.current.running).toMatchObject({ id, progress: "checking", hash: undefined });
    act(() => {
      reportPeriod(id, { progress: "wallet" });
    });
    expect(view.result.current.running?.progress).toBe("wallet");
    act(() => {
      reportPeriod(id, { progress: "confirming", hash: txHash(1) });
    });
    expect(view.result.current.running).toMatchObject({ progress: "confirming", hash: txHash(1) });
    deliver(id, "advanced");
    expect(view.result.current.running).toBeUndefined();
    expect(view.result.current.results).toMatchObject([{ id, hash: txHash(1), result: { code: "advanced" } }]);
    expect(seen).toEqual([]);
  });

  it("is one toast after the visitor left the case, which says nothing of it on their return", () => {
    const subject = newCase();
    const seen = toasts();
    const view = card(subject);
    const id = press(subject);
    view.unmount();
    deliver(id, "advanced");
    expect(seen).toMatchObject([{ id, result: { code: "advanced" } }]);
    expect(card(subject).result.current).toEqual({ running: undefined, results: [] });
  });

  it("is the card again when the visitor came back while the press ran", () => {
    const subject = newCase();
    const seen = toasts();
    const view = card(subject);
    const id = press(subject);
    view.unmount();
    const back = card({ ...subject, account: A.toLowerCase() as `0x${string}` });
    expect(back.result.current.running?.id).toBe(id);
    deliver(id, "advanced");
    expect(codes(back)).toEqual(["advanced"]);
    expect(seen).toEqual([]);
  });

  it.each([
    ["account", { account: B }],
    ["chain", { chainId: 100 }],
    ["case", { disputeId: 10_000n }],
  ] as const)("is a toast, never the card of another %s", (_, other) => {
    const subject = newCase();
    const seen = toasts();
    const view = card(subject);
    const id = press(subject);
    view.rerender({ ...subject, ...other });
    expect(view.result.current).toEqual({ running: undefined, results: [] });
    deliver(id, "reverted");
    expect(view.result.current).toEqual({ running: undefined, results: [] });
    expect(seen).toMatchObject([{ ...subject, result: { code: "reverted" } }]);
  });
});

describe("how long a result stays", () => {
  const SETTLED: Record<PeriodResultCode, boolean> = {
    advanced: true,
    ruled: true,
    unknown: true,
    rejected: true,
    "not-checked": true,
    timeout: true,
    "not-told": true,
    reverted: true,
    "state-changed": true,
    "not-due": true,
    "pass-refused": true,
    "ruling-refused": true,
    "wrong-account": true,
    "wrong-chain": true,
    "in-flight": true,
    // Its request is still open in the wallet, or its transaction has no receipt yet.
    "timeout-request": false,
    late: false,
    pending: false,
  };
  const all = Object.entries(SETTLED) as [PeriodResultCode, boolean][];

  it("until the next press in the case, but for one that can still change", () => {
    for (const [code, isSettled] of all) {
      const [subject, other] = [newCase(), newCase()];
      const [view, elsewhere] = [card(subject), card(other)];
      deliver(press(subject), code);
      deliver(press(other), code);
      deliver(press(subject), "rejected");
      expect(codes(view)).toEqual(isSettled ? ["rejected"] : [code, "rejected"]);
      expect(codes(elsewhere)).toEqual([code]);
    }
  });

  it("until the card leaves, but for one that can still change", () => {
    for (const [code, isSettled] of all) {
      const subject = newCase();
      const view = card(subject);
      deliver(press(subject), code);
      expect(codes(view)).toEqual([code]);
      view.unmount();
      expect(codes(card(subject))).toEqual(isSettled ? [] : [code]);
    }
  });

  it("until the visitor closes it, and what came of its press later shows after another press and a visit elsewhere", () => {
    const subject = newCase();
    const view = card(subject);
    const id = press(subject);
    deliver(id, "timeout-request");
    act(() => {
      dismissPeriodResult(id);
    });
    expect(codes(view)).toEqual([]);
    deliver(press(subject), "rejected");
    view.unmount();
    const back = card(subject);
    expect(codes(back)).toEqual([]);
    deliver(id, "advanced");
    expect(codes(back)).toEqual(["advanced"]);
  });
});
