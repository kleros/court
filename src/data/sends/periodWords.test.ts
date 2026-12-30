// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PeriodOutcome, PeriodSendError, PeriodSendResult } from "../../core/index.ts";
import type { PeriodProgress } from "./periodOutcomes.ts";
import { periodProgressWords, periodResultCode, periodResultWords } from "./periodWords.ts";

// Each table names every member of its type, so a member that is added later fails the type check here until the
// table says what the visitor reads for it.

const ACCOUNT = "0x00000000000000000000000000000000000A11cE";
const HASH = `0x${"ab".repeat(32)}` as const;
const CASE = { chainId: 100, account: ACCOUNT } as const;
const short = (account: string) => `short(${account})`;

/** What a result reads like: its tone, its sentence as the title and the text, and whether its transaction is linked. */
interface Look {
  readonly tone: "success" | "info" | "warning" | "error";
  readonly title: string;
  readonly msg?: string;
  readonly transaction: boolean;
}

const PASSED: Look = { tone: "success", title: "Period passed.", transaction: true };
const EXECUTED: Look = { tone: "success", title: "Ruling executed.", transaction: true };
const UNKNOWN: Look = {
  tone: "warning",
  title: "The transaction is on the chain, but the app could not confirm that it changed this case.",
  transaction: true,
};
const REJECTED: Look = {
  tone: "info",
  title: "You rejected the request in your wallet.",
  msg: "Nothing was sent.",
  transaction: false,
};
const NOT_CHECKED: Look = {
  tone: "error",
  title: "The app could not finish its checks before sending, so nothing was sent.",
  msg: "You can try again.",
  transaction: false,
};
const NO_ANSWER: Look = {
  tone: "warning",
  title: "Your wallet has not answered for 5 minutes.",
  msg: "Nothing was sent.",
  transaction: false,
};
const REQUEST_LEFT_OPEN: Look = {
  tone: "warning",
  title: "Your wallet has not answered for 5 minutes.",
  msg: "If you accept the request there, the transaction is still sent.",
  transaction: false,
};
const NOT_TOLD: Look = {
  tone: "warning",
  title: "The app could not tell whether the transaction was sent.",
  msg: "Check your wallet's activity before you try again.",
  transaction: false,
};
const FAILED: Look = {
  tone: "error",
  title: "The transaction failed.",
  msg: "It did not change this case.",
  transaction: true,
};
const NOT_CONFIRMED: Look = {
  tone: "warning",
  title: "Not confirmed after 10 minutes.",
  msg: "The transaction may still go through. The app keeps checking while this page is open.",
  transaction: true,
};
const CHANGED: Look = {
  tone: "warning",
  title: "This case has changed, so nothing was sent.",
  transaction: false,
};
const NOT_DUE: Look = {
  tone: "warning",
  title: "This button works from one hour after the period's end.",
  msg: "That time has not come yet, so nothing was sent.",
  transaction: false,
};
const PASS_REFUSED: Look = {
  tone: "warning",
  title: "The chain refuses this now, so nothing was sent.",
  transaction: false,
};
const RULING_REFUSED: Look = {
  tone: "warning",
  title: "This case's contract refuses the ruling, so nothing was sent.",
  transaction: false,
};
const OTHER_ACCOUNT: Look = {
  tone: "error",
  title: `Your wallet was not on account short(${ACCOUNT}), so nothing was sent.`,
  transaction: false,
};
const OTHER_CHAIN: Look = {
  tone: "error",
  title: "Your wallet was not on Gnosis Chain, so nothing was sent.",
  transaction: false,
};
const IN_FLIGHT: Look = {
  tone: "warning",
  title: "Your last request is still being processed. You can send another once it finishes.",
  transaction: false,
};

const endsAs = (result: PeriodSendResult, hasOpened: boolean) =>
  periodResultWords(CASE, periodResultCode(result, hasOpened), short);

describe("the words of what a press ends with", () => {
  const OUTCOMES: Record<PeriodOutcome, Look> = { advanced: PASSED, ruled: EXECUTED, unknown: UNKNOWN };
  it.each(Object.entries(OUTCOMES) as [PeriodOutcome, Look][])("after a mined transaction: %s", (outcome, look) => {
    const result = { ok: true, outcome, hash: HASH, blockNumber: 1n, state: { ok: false } } as const;
    expect(endsAs(result, true)).toEqual(look);
  });

  /** For a transaction request that never opened in the wallet, then for one that did. */
  const ERRORS: Record<PeriodSendError, readonly [unopened: Look, opened: Look]> = {
    rejected: [REJECTED, REJECTED],
    "read-failed": [NOT_CHECKED, NOT_CHECKED],
    "invalid-plan": [NOT_CHECKED, NOT_CHECKED],
    "wallet-error": [NOT_CHECKED, NOT_TOLD],
    failed: [NOT_CHECKED, NOT_TOLD],
    "wallet-timeout": [NO_ANSWER, REQUEST_LEFT_OPEN],
    // Without a hash.
    pending: [NOT_TOLD, NOT_TOLD],
    reverted: [FAILED, FAILED],
    "state-changed": [CHANGED, CHANGED],
    "not-due": [NOT_DUE, NOT_DUE],
    "pass-refused": [PASS_REFUSED, PASS_REFUSED],
    "ruling-refused": [RULING_REFUSED, RULING_REFUSED],
    "wrong-account": [OTHER_ACCOUNT, OTHER_ACCOUNT],
    "wrong-chain": [OTHER_CHAIN, OTHER_CHAIN],
    "in-flight": [IN_FLIGHT, IN_FLIGHT],
  };
  it.each(Object.entries(ERRORS) as [PeriodSendError, readonly [Look, Look]][])(
    "without a request in the wallet, and with one: %s",
    (error, [unopened, opened]) => {
      expect(endsAs({ ok: false, error }, false)).toEqual(unopened);
      expect(endsAs({ ok: false, error }, true)).toEqual(opened);
    },
  );

  it("when the transaction is not confirmed in time", () => {
    expect(endsAs({ ok: false, error: "pending", hash: HASH }, true)).toEqual(NOT_CONFIRMED);
  });

  it("when the wallet gives a transaction after core stopped waiting", () => {
    expect(periodResultWords(CASE, "late", short)).toEqual({
      tone: "warning",
      title: "An earlier transaction may still go through.",
      transaction: true,
    });
  });
});

describe("the line of a press that runs", () => {
  const LINES: Record<PeriodProgress, string> = {
    checking: "Checking this case…",
    wallet: "Waiting for your wallet…",
    confirming: "Waiting for the transaction to be confirmed.",
  };
  it.each(Object.entries(LINES) as [PeriodProgress, string][])("while %s", (progress, line) => {
    expect(periodProgressWords(progress)).toBe(line);
  });
});
