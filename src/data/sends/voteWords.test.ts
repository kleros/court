// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { StoredItem, UnsavedText, VoteCheck, VoteWarning } from "../../core/index.ts";
import type { VoteEntry, VoteProgress, VoteResultCode } from "./voteOutcomes.ts";
import {
  unsavedTextWords,
  voteCheckWords,
  voteLabel,
  voteProgressWords,
  voteResultWords,
  voteWarningWords,
  type AnswerLimits,
  type VoteWords,
} from "./voteWords.ts";

// Each table names every member of its type, so a member that is added later fails the type check here until the
// table says what the juror reads for it.

const VOTER = "0x08313132f5042f1cCAC8B1994cc0705a35f5BD5A";
const short = (account: string) => `short(${account})`;

const ENTRY: VoteEntry = {
  id: "vote-1",
  chainId: 100,
  account: VOTER,
  disputeId: 1678n,
  round: 0n,
  progress: "checking",
  unsavedText: undefined,
  hash: undefined,
  result: undefined,
};

type Look = readonly [tone: VoteWords["tone"], title: string, msg?: string];

const WITHOUT_TRANSACTION: Partial<Record<VoteResultCode, Look>> = {
  "already-cast": ["success", "Your votes are already cast."],
  cast: ["success", "Your votes are cast."],
  "cast-other-value": [
    "warning",
    "Your votes were already cast with another answer.",
    "The card shows the one that counts.",
  ],
  rejected: ["info", "You rejected the request in your wallet.", "Your vote was not sent."],
  "wallet-error": ["error", "Your wallet reported an error.", "Your vote was not sent."],
  "not-prepared": ["error", "This answer could not be prepared, so nothing was sent."],
  timeout: ["warning", "Your wallet has not answered for 5 minutes.", "Your vote was not sent."],
  "timeout-request": [
    "warning",
    "Your wallet has not answered for 5 minutes.",
    "If you accept the request there, your vote is still sent.",
  ],
  "wrong-account": [
    "error",
    `Your wallet was not on account short(${VOTER}), so your vote was not sent.`,
    "Switch it, then try again.",
  ],
  "wrong-chain": [
    "error",
    "Your wallet was not on Gnosis Chain, so your vote was not sent.",
    "Switch it, then try again.",
  ],
  "read-failed": [
    "error",
    "The app could not finish its checks before sending, so your vote was not sent.",
    "You can try again.",
  ],
  "period-ended": ["warning", "The period ended before your vote was sent."],
  "votes-changed": ["warning", "Your votes changed while you were sending.", "Check them and press again."],
  "text-too-short": ["warning", "Write at least 20 characters to explain your vote."],
};
const WITH_TRANSACTION: Partial<Record<VoteResultCode, Look>> = {
  sent: ["success", "Vote sent."],
  "not-told": [
    "warning",
    "The app could not tell whether your vote was sent.",
    "Check your wallet's activity before you try again.",
  ],
  late: ["warning", "An earlier transaction may still go through.", "If it does, that one counts."],
  reverted: ["error", "The transaction failed.", "Your vote was not counted."],
  "reverted-earlier": ["error", "The transaction failed.", "Your vote was not counted."],
  "reverted-open": ["error", "The transaction failed.", "Your vote was not counted. You can try again."],
  pending: [
    "warning",
    "Not confirmed after 10 minutes, so it is not known yet whether your vote counts.",
    "The app keeps checking while this page is open.",
  ],
};
/** Whether the words show the press's transaction with them. */
const RESULTS: Record<VoteResultCode, boolean> = {
  sent: true,
  "already-cast": false,
  cast: false,
  "cast-other-value": false,
  rejected: false,
  "wallet-error": false,
  "not-told": true,
  "not-prepared": false,
  timeout: false,
  "timeout-request": false,
  late: true,
  reverted: true,
  "reverted-earlier": true,
  "reverted-open": true,
  pending: true,
  "wrong-account": false,
  "wrong-chain": false,
  "read-failed": false,
  "period-ended": false,
  "votes-changed": false,
  "text-too-short": false,
};

describe("the words of a vote's result", () => {
  it.each(Object.entries(RESULTS) as [VoteResultCode, boolean][])("for %s", (code, transaction) => {
    const [tone, title, msg] = (transaction ? WITH_TRANSACTION : WITHOUT_TRANSACTION)[code] ?? [];
    expect(voteResultWords(ENTRY, code, short)).toEqual({
      tone,
      title,
      ...(msg === undefined ? {} : { msg }),
      transaction,
    });
  });

  it("are labelled with the case and its chain, and with the account when the wallet shows another one", () => {
    const outcome = (otherAccount: boolean) => ({
      ...ENTRY,
      result: { code: "sent", delivery: "toast", otherAccount, dismissed: false } as const,
    });
    expect(voteLabel(outcome(false), short)).toBe("Case #1678 on Gnosis Chain");
    expect(voteLabel(outcome(true), short)).toBe(`Case #1678 on Gnosis Chain, account short(${VOTER})`);
  });
});

describe("the line of a vote that runs", () => {
  const LINES: Record<VoteProgress, string> = {
    checking: "Checking your votes…",
    signing: "Waiting for your signature…",
    "signing-text": "Waiting for your signature to save your justification.",
    "saving-text": "Saving your justification…",
    wallet: "Waiting for your wallet…",
    confirming: "Waiting for the transaction to be confirmed.",
  };
  it.each(Object.entries(LINES) as [VoteProgress, string][])("for %s", (progress, line) => {
    expect(voteProgressWords(progress)).toBe(line);
  });
});

describe("the sentence of a justification that was not saved", () => {
  const TEXTS: Record<UnsavedText, string> = {
    "not-signed": "You did not sign for your justification, so it was not saved.",
    "not-confirmed": "We could not confirm that your justification was saved.",
    "not-saved": "Your justification was not saved.",
  };
  const RUNNING: Record<VoteProgress, boolean> = {
    checking: false,
    signing: false,
    "signing-text": false,
    "saving-text": false,
    wallet: true,
    confirming: false,
  };
  const result = { code: "sent", delivery: "card", otherAccount: false, dismissed: false } as const;

  it.each(Object.entries(TEXTS) as [UnsavedText, string][])(
    "for %s, with how to try again only while the wallet can still refuse the vote",
    (unsavedText, sentence) => {
      for (const [progress, canRefuse] of Object.entries(RUNNING) as [VoteProgress, boolean][]) {
        const tryAgain = " Your vote goes on. To try again, reject the request in your wallet.";
        expect(unsavedTextWords({ ...ENTRY, progress, unsavedText })).toBe(
          canRefuse ? `${sentence}${tryAgain}` : sentence,
        );
        expect(unsavedTextWords({ ...ENTRY, progress, unsavedText, result })).toBe(sentence);
      }
    },
  );

  it("is none while nothing says that it was not saved", () => {
    expect(unsavedTextWords({ ...ENTRY, progress: "wallet" })).toBeUndefined();
    expect(unsavedTextWords({ ...ENTRY, result })).toBeUndefined();
  });
});

describe("why the check of a vote does not open", () => {
  type CheckError = Extract<VoteCheck, { readonly ok: false }>["error"];
  const day = (year: number) => ({ kind: "date", year, month: 1, day: 1 }) as const;
  const ANSWERS = {
    refuse: { kind: "refuse" },
    reserved: { kind: "reserved", ruling: 2n },
    option: { kind: "option", position: 0 },
    options: { kind: "options", positions: [0, 1] },
    number: { kind: "number", text: "1" },
    date: day(2026),
    hash: { kind: "hash", text: "0x1" },
  } as const;
  const NOT_PREPARED = "This answer could not be prepared, so nothing was sent.";
  const NOT_ACCEPTED = "This case does not accept this answer.";
  const TOO_LARGE = "This number is too large. The largest this case accepts is 1,000.5.";
  const by = (words: Partial<Record<keyof typeof ANSWERS, string>>) => words;
  const ERRORS: Record<CheckError, string | Partial<Record<keyof typeof ANSWERS, string>>> = {
    "not-a-number": "Enter a number, with a dot before the decimals.",
    "too-many-decimals": "Use at most 18 decimal places.",
    "above-max": by({ number: TOO_LARGE, hash: NOT_ACCEPTED }),
    "above-number-of-choices": by({
      number: TOO_LARGE,
      options: "This case does not accept this combination of answers.",
      reserved: NOT_ACCEPTED,
      option: NOT_ACCEPTED,
      date: NOT_ACCEPTED,
      hash: NOT_ACCEPTED,
    }),
    "invalid-date": "Choose a date.",
    "date-out-of-range": by({ date: "Choose an earlier day." }),
    "invalid-hash": "Enter a hash: 0x and up to 64 characters, 0-9 and a-f.",
    "justification-required": "Write at least 20 characters to explain your vote.",
    "not-voting-period": "This period has ended, so nothing was sent.",
    "nothing-to-send": "Your votes are already cast.",
    "invalid-request": NOT_PREPARED,
    "invalid-input": NOT_PREPARED,
    "not-offered": NOT_PREPARED,
    "unknown-option": NOT_PREPARED,
    "duplicate-option": NOT_PREPARED,
    "unknown-reserved": NOT_PREPARED,
    "not-whole-day": NOT_PREPARED,
    "not-canonical": NOT_PREPARED,
    "invalid-number-of-choices": NOT_PREPARED,
    "not-an-answer": NOT_PREPARED,
    "decode-mismatch": NOT_PREPARED,
    // Only a reveal of a hidden vote ends in these.
    "commit-mismatch": NOT_PREPARED,
    "no-revealable-value": NOT_PREPARED,
  };
  const limits = (answer: AnswerLimits["answer"], precision = 18): AnswerLimits => ({
    answer,
    precision,
    largest: "1,000.5",
  });

  it.each(Object.entries(ERRORS) as [CheckError, (typeof ERRORS)[CheckError]][])("for %s", (error, words) => {
    const expected = typeof words === "string" ? { refuse: words, number: words } : words;
    for (const [kind, sentence] of Object.entries(expected) as [keyof typeof ANSWERS, string][])
      expect(voteCheckWords(error, limits(ANSWERS[kind]))).toBe(sentence);
  });

  it("names the file's own number of decimal places", () => {
    expect(voteCheckWords("too-many-decimals", limits(ANSWERS.number, 2))).toBe("Use at most 2 decimal places.");
    expect(voteCheckWords("too-many-decimals", limits(ANSWERS.number, 1))).toBe("Use at most 1 decimal place.");
    expect(voteCheckWords("too-many-decimals", limits(ANSWERS.number, 0))).toBe("Enter a whole number.");
  });

  it("says on which side a day is out of range", () => {
    expect(voteCheckWords("date-out-of-range", limits(day(1969)))).toBe("Choose 1 January 1970 or a later day.");
    expect(voteCheckWords("date-out-of-range", limits(day(275_761)))).toBe("Choose an earlier day.");
  });
});

describe("the words of a warning", () => {
  const ITEMS: Record<StoredItem, string | undefined> = {
    "justification-draft": "This browser cannot save your draft.",
    // The next press asks for the key again.
    "derived-key": undefined,
    // Only hidden votes store these.
    salt: undefined,
    vote: undefined,
    "commit-record": undefined,
  };
  it.each(Object.entries(ITEMS) as [StoredItem, string | undefined][])(
    "for a %s that was not stored",
    (item, words) => {
      expect(voteWarningWords({ kind: "storage-unavailable", item })).toBe(words);
      expect(voteWarningWords({ kind: "storage-write-failed", item })).toBe(words);
    },
  );

  /** Nothing the juror can act on, or only a hidden vote's. */
  const SILENT: Record<Exclude<VoteWarning["kind"], "storage-unavailable" | "storage-write-failed">, VoteWarning> = {
    "derived-key-signer-mismatch": { kind: "derived-key-signer-mismatch", recovered: VOTER },
    "derived-key-not-recoverable": { kind: "derived-key-not-recoverable" },
    "salt-signer-mismatch": { kind: "salt-signer-mismatch", recovered: VOTER },
    "salt-not-recoverable": { kind: "salt-not-recoverable" },
    "salt-not-repeated": { kind: "salt-not-repeated", reason: "different" },
  };
  it.each(Object.entries(SILENT))("are none for %s", (_kind, warning) => {
    expect(voteWarningWords(warning)).toBeUndefined();
  });
});
