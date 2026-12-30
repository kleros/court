import { act, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainName, explorerTransactionUrl, type VoteState } from "../core/index.ts";
import { JUROR, OTHER } from "../core/testing/staking-fixture.ts";
import { deliverAtlas, startAtlasPress } from "../data/sends/atlasOutcomes.ts";
import { deliver, startSend } from "../data/sends/outcomes.ts";
import { deliverPeriod, reportPeriod, startPeriod, usePeriodOutcomes } from "../data/sends/periodOutcomes.ts";
import {
  deliverVote,
  forgetUnsavedTexts,
  reportVote,
  settleVotes,
  startVote,
  useVoteOutcomes,
} from "../data/sends/voteOutcomes.ts";
import type { Services } from "../data/services.ts";
import { A } from "../test/case/caseWorld.ts";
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

describe("ToastHost's vote toasts", () => {
  /** A vote whose case is not on screen, so its results are toasts. */
  const vote = () => startVote({ chainId: 100, account: JUROR, disputeId: 7n, round: 0n });
  const label = `Case #7 on ${chainName(100)}`;
  const regions = () => ["status", "alert"].map((role) => screen.getByRole(role).textContent);

  it("says once, under its case and chain, what came of a vote after the juror left, with its transaction", () => {
    render(<ToastHost />);
    act(() => {
      deliverVote(vote(), "sent", { account: JUROR, hash: HASH });
    });
    expect(regions()[0]).toMatch(new RegExp(`^${label}Vote sent\\.`));
    expect(regions()[1]).toBe("");
    expect(screen.getByRole("link").getAttribute("href")).toBe(explorerTransactionUrl(100, HASH));
    act(() => {
      vi.advanceTimersByTime(9_999);
    });
    expect(regions()[0]).not.toBe("");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(regions()).toEqual(["", ""]);
  });

  it("names the vote's account when the wallet showed another one, and says that the text was not saved", () => {
    render(<ToastHost />);
    act(() => {
      const id = vote();
      reportVote(id, { progress: "checking", unsavedText: "not-confirmed", hash: undefined });
      deliverVote(id, "rejected", { account: OTHER });
    });
    expect(regions()).toEqual([
      `${label}, account 0x0000…11ceYou rejected the request in your wallet. Your vote was not sent. We could not confirm that your justification was saved.`,
      "",
    ]);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("replaces a vote's toast with its later result", () => {
    render(<ToastHost />);
    const id = vote();
    act(() => {
      deliverVote(id, "timeout-request", { account: JUROR });
    });
    expect(regions()[0]).toBe(
      `${label}Your wallet has not answered for 5 minutes. If you accept the request there, your vote is still sent.`,
    );
    act(() => {
      deliverVote(id, "wallet-error", { account: JUROR });
    });
    expect(regions()).toEqual(["", `${label}Your wallet reported an error. Your vote was not sent.`]);
  });

  it.each([
    ["timeout-request", "rejected"],
    ["pending", "cast"],
  ] as const)("takes back what it said of a vote (%s) once the case shows a later result (%s)", (before, after) => {
    render(<ToastHost />);
    const [id, other] = [vote(), startVote({ chainId: 100, account: JUROR, disputeId: 8n, round: 0n })];
    act(() => {
      deliverVote(id, before, { account: JUROR });
      deliverVote(other, "wallet-error", { account: JUROR });
    });
    const case7 = renderHook(() => useVoteOutcomes(100, JUROR, 7n));
    expect(regions()[0]).toContain(label);
    act(() => {
      deliverVote(id, after, { account: JUROR });
    });
    expect(case7.result.current.results.map(({ result }) => result.code)).toEqual([after]);
    expect(regions()).toEqual(["", expect.stringContaining("Case #8")]);
  });

  it("takes back that a text was not saved once a later vote saved it, in the time that the toast has left", () => {
    render(<ToastHost />);
    const case7 = { chainId: 100, account: JUROR, disputeId: 7n, round: 0n } as const;
    const case8 = { ...case7, disputeId: 8n };
    act(() => {
      for (const subject of [case7, case8]) {
        const id = startVote(subject);
        reportVote(id, { progress: "checking", unsavedText: "not-saved", hash: undefined });
        deliverVote(id, "rejected", { account: JUROR });
      }
      vi.advanceTimersByTime(6_000);
    });
    const REJECTED = "You rejected the request in your wallet. Your vote was not sent.";
    const NOT_SAVED = " Your justification was not saved.";
    const other = `Case #8 on ${chainName(100)}${REJECTED}${NOT_SAVED}`;
    act(() => {
      forgetUnsavedTexts({ ...case7, round: 1n });
    });
    expect(regions()).toEqual([`${label}${REJECTED}${NOT_SAVED}${other}`, ""]);
    act(() => {
      forgetUnsavedTexts(case7);
      vi.advanceTimersByTime(3_999);
    });
    expect(regions()).toEqual([`${label}${REJECTED}${other}`, ""]);
    act(() => {
      vi.advanceTimersByTime(1);
      forgetUnsavedTexts(case8);
    });
    expect(regions()).toEqual(["", ""]);
  });

  describe("once the votes are read again", () => {
    const VOTES = { chainId: 100, account: JUROR, disputeId: 7n, round: 0n } as const;
    const seat = {
      voteID: 0n,
      appeal: 0n,
      account: JUROR,
      commit: `0x${"0".repeat(64)}`,
      choice: 1n,
      voted: true,
    } as const;
    const read = (now: Partial<VoteState>) => {
      const state = { ...VOTES, period: 2, seats: [seat], ...now } as VoteState;
      settleVotes({ wallet: { account: JUROR } } as Services, state, false);
    };

    it("takes back that a vote was not sent, with the note of its text, when those of its round are all cast", () => {
      render(<ToastHost />);
      act(() => {
        // The second press takes the place of the first, whose toast stays.
        for (const round of [1n, 0n]) {
          const id = startVote({ ...VOTES, round });
          reportVote(id, { progress: "checking", unsavedText: "not-saved", hash: undefined });
          deliverVote(id, "rejected", { account: JUROR });
        }
      });
      const toast = `${label}You rejected the request in your wallet. Your vote was not sent. Your justification was not saved.`;
      const open = [{ ...seat, voted: false }];
      act(() => {
        read({ seats: open });
        read({ seats: open, period: 3 });
        read({ round: 2n });
        read({ disputeId: 8n });
        read({ account: OTHER });
        read({ chainId: 1 });
      });
      expect(regions()).toEqual([toast + toast, ""]);
      act(() => {
        read({});
      });
      expect(regions()).toEqual([toast, ""]);
      act(() => {
        read({ round: 1n });
      });
      expect(regions()).toEqual(["", ""]);
    });

    it.each(["sent", "already-cast", "cast", "cast-other-value"] as const)("keeps a toast that says so: %s", (code) => {
      render(<ToastHost />);
      act(() => {
        deliverVote(vote(), code, { account: JUROR });
      });
      const told = regions();
      expect(told[0]).toContain(label);
      act(() => {
        read({});
      });
      expect(regions()).toEqual(told);
    });
  });

  it.each([
    ["pending", "Not confirmed after 10 minutes, so it is not known yet whether your vote counts."],
    ["cast-other-value", "Your votes were already cast with another answer."],
    ["votes-changed", "Your votes changed while you were sending."],
  ] as const)("leaves out what %s says of the case's page, which is not on screen", (code, words) => {
    render(<ToastHost />);
    act(() => {
      deliverVote(vote(), code, { account: JUROR });
    });
    expect(regions()).toEqual([`${label}${words}`, ""]);
  });
});

describe("ToastHost's toasts of Pass Period and Execute Ruling", () => {
  /** A press whose case is not on screen, so its results are toasts. */
  const pass = (disputeId = 7n) => {
    const id = startPeriod({ chainId: 100, account: JUROR, disputeId });
    reportPeriod(id, { progress: "confirming", hash: HASH });
    return id;
  };
  const label = `Case #7 on ${chainName(100)}`;
  const regions = () => ["status", "alert"].map((role) => screen.getByRole(role).textContent);

  it("says under its case and chain what came of a press after the visitor left, with its transaction", () => {
    render(<ToastHost />);
    act(() => {
      // The same account in other letter case.
      deliverPeriod(pass(), "advanced", A);
    });
    expect(regions()).toEqual([expect.stringMatching(new RegExp(`^${label}Period passed\\.`)), ""]);
    expect(screen.getByRole("link").getAttribute("href")).toBe(explorerTransactionUrl(100, HASH));
  });

  it("replaces a press's toast with its later result, and names its account when the wallet showed another one", () => {
    render(<ToastHost />);
    const id = pass();
    act(() => {
      deliverPeriod(id, "timeout-request", JUROR);
    });
    expect(regions()).toEqual([
      `${label}Your wallet has not answered for 5 minutes. If you accept the request there, the transaction is still sent.`,
      "",
    ]);
    expect(screen.queryByRole("link")).toBeNull();
    act(() => {
      deliverPeriod(id, "reverted", OTHER);
    });
    expect(regions()[0]).toBe("");
    expect(regions()[1]).toContain(`${label}, account 0x0000…11ceThe transaction failed. It did not change this case.`);
  });

  it("takes back what it said of a press once the case shows a later result, which gets no toast", () => {
    render(<ToastHost />);
    const [id, other] = [pass(), pass(8n)];
    act(() => {
      deliverPeriod(id, "pending", JUROR);
      deliverPeriod(other, "not-checked", JUROR);
    });
    const case7 = renderHook(() => usePeriodOutcomes(100, JUROR, 7n));
    expect(regions()[0]).toContain(label);
    act(() => {
      deliverPeriod(id, "advanced", JUROR);
    });
    expect(case7.result.current.results.map(({ result }) => result.code)).toEqual(["advanced"]);
    expect(regions()).toEqual(["", expect.stringContaining("Case #8")]);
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
