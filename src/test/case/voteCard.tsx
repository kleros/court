import { fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, vi } from "vitest";
import type { CaseFileLoad, NumberDisplay } from "../../core/index.ts";
import {
  courtAnswers,
  disputeAnswers,
  SOME_COMMIT,
  type DisputeModel,
  type SeatModel,
} from "../../core/testing/dashboard-fixture.ts";
import { justificationOracle } from "../../core/testing/justification-oracle.ts";
import { memoryStorage, rejection } from "../../core/testing/vote-fixture.ts";
import { derivedKeyStorageKey } from "../../core/vote-secrets.ts";
import {
  useCase,
  useCaseFile,
  useCaseRounds,
  useVoteState,
  type CaseFileView,
  type CaseRead,
  type CaseSnapshot,
} from "../../data/index.ts";
import { NO_ANSWERS, useAnswers } from "../../pages/case/answers.ts";
import { shownFile } from "../../pages/case/caseView.ts";
import { VoteCard } from "../../pages/case/vote/VoteCard.tsx";
import { createAppRoutes, useSubject, type CasePageProps } from "../../routing/index.ts";
import type { CoreWalletAnswers } from "../wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, createTestWallet } from "../wallet/testWallet.ts";
import { A, B, world as caseWorld, LENGTHS, loaded, model, pass } from "./caseWorld.ts";
import { courts, openCase } from "./openCase.tsx";

// The vote card on the case of the world, with the reads the case page gives it, and how its tests read and press it.

export const QUESTION = "Does the tag comply?";
export const YES_NO = { type: "single-select", titles: ["Yes", "No"] };

export const REFUSE = "Refuse to Arbitrate / Invalid, answer 0";
export const YES = "Answer 1, Yes";
export const NO = "Answer 2, No";

export const NOT_READ = "We could not read your votes in this case.";
export const OPEN_REQUEST = "A request is still open in your wallet. Answer or reject it there.";

/** What A wrote before, long enough to vote with. */
export const TEXT = "The evidence shows it was delivered.";
/** Where the browser keeps a juror's text for a case. */
export const draftKey = (account: string, caseId = 7, chainId = 1) =>
  `@kleros/court/${chainId}/${account}/${caseId}/justification-draft`;
/** A case on the chain, opened in a browser that has A's text for it. */
export const world = (
  answers: Parameters<typeof caseWorld>[0],
  walletAnswers: Parameters<typeof caseWorld>[1] = {},
  storage: Parameters<typeof caseWorld>[2] = memoryStorage({ [draftKey(A)]: TEXT }),
) => caseWorld(answers, walletAnswers, storage);

/** The case page's reads the card stands on, and the card. */
function FoundCase({ snapshot, isCurrent }: { readonly snapshot: CaseSnapshot; readonly isCurrent: boolean }) {
  const { account } = useSubject();
  const rounds = useCaseRounds(snapshot, isCurrent, "rounds");
  const votes = useVoteState(snapshot, rounds.data, account, NOT_READ);
  const file = useCaseFile(snapshot);
  const shown = shownFile(file);
  const [numbers, setNumbers] = useState<NumberDisplay>("dec");
  const compared = useAnswers(shown, numbers);
  const answersFile: CaseFileView = compared === undefined ? { status: "loading", load: file.load } : file;
  return (
    <VoteCard
      snapshot={snapshot}
      rounds={rounds.data}
      votes={votes}
      file={answersFile}
      shown={shown}
      answers={compared ?? NO_ANSWERS}
      onNumbersChange={setNumbers}
    />
  );
}

function Case({ caseId }: CasePageProps) {
  const read: CaseRead = useCase(useSubject(), caseId, "case");
  if (read.data?.dispute === undefined) return null;
  return <FoundCase snapshot={read.data} isCurrent={read.isCurrent} />;
}
const None = () => null;
/** The app's routes, whose case page is the vote card alone. */
export const Routes = createAppRoutes({
  Home: None,
  EmailConfirmation: None,
  Courts: None,
  JoinCourt: None,
  Cases: None,
  Case,
  Tokens: None,
  ConvertPnk: None,
});

/** A's seats: open, committed, voted, revealed; the votes are for the case's second answer. */
const SEATS: Readonly<Record<string, SeatModel>> = {
  o: { account: A },
  c: { account: A, commit: SOME_COMMIT },
  v: { account: A, voted: true, choice: 2n },
  r: { account: A, commit: SOME_COMMIT, voted: true, choice: 2n },
};
export const seatsOf = (kinds: string) => [...kinds].map((kind) => SEATS[kind] as SeatModel);
export const votedFor = (...choices: readonly bigint[]) =>
  choices.map((choice) => ({ ...SEATS.v, choice }) as SeatModel);

/** The case with A's seats and one of another juror, in a court with or without hidden votes. */
export const chain = (
  period: number,
  seats: string | readonly SeatModel[],
  isHidden = false,
  changes: Partial<DisputeModel> = {},
) => [
  ...disputeAnswers(
    model({
      period,
      rounds: [{ seats: [...(typeof seats === "string" ? seatsOf(seats) : seats), { account: B }] }],
      ...changes,
    }),
  ),
  ...courtAnswers(changes.chainId ?? 1, 2n, isHidden, LENGTHS),
];

/** Opens the case for A, or without a wallet. */
export async function open(w: ReturnType<typeof world>, isConnected = true) {
  return openCase(w, { Routes, wallet: isConnected ? await createConnectedTestWallet() : createTestWallet() });
}

let votes = 100;

interface Voting {
  readonly seats?: string;
  readonly changes?: Partial<DisputeModel>;
  /** What the wallet answers; by default it refuses the transaction. */
  readonly answers?: CoreWalletAnswers;
  /** The browser's storage but for the text; by default the key for justifications. */
  readonly items?: Readonly<Record<string, string>>;
  /** What shows the case; the vote card alone by default. */
  readonly Page?: typeof Routes;
}

/**
 * A case in the Voting period, opened for A with a text in the box. Each has a number of its own, because what came of
 * a vote is kept per case for the document.
 */
export async function openVote({
  seats = "o",
  changes = {},
  answers = {},
  items = { [derivedKeyStorageKey(A) as string]: justificationOracle.derivedSecret },
  Page = Routes,
}: Voting = {}) {
  votes += 1;
  const disputeId = BigInt(votes);
  const storage = memoryStorage({ [draftKey(A, votes)]: TEXT, ...items });
  /** The data of each transaction the wallet was asked for. */
  const transactions: unknown[] = [];
  const at = (period: number, now: string | readonly SeatModel[], more: Partial<DisputeModel> = {}) => [
    ...chain(period, now, false, { disputeId, ...changes, ...more }),
    ...courts(),
  ];
  const w = caseWorld(
    at(2, seats),
    {
      ...answers,
      send: (request) => {
        transactions.push(request.data);
        return answers.send?.(request) ?? Promise.reject(rejection());
      },
    },
    storage,
  );
  const wallet = await createConnectedTestWallet();
  const view = await openCase(w, { Routes: Page, wallet, path: `/1/cases/${votes}` });
  return { w, wallet, view, storage, disputeId, transactions, at };
}

/** The bodies of the justifications sent to their service. */
export const posts = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/put-justification"))
    .map(([, init]) => String(init?.body));

/** The service of the justifications answers so from now on. */
export const saves = (answer: () => Promise<Response>) => {
  const others = vi.mocked(fetch).getMockImplementation();
  vi.mocked(fetch).mockImplementation((url, init) =>
    String(url).endsWith("/put-justification") ? answer() : (others as typeof fetch)(url, init),
  );
};

/** The case file with these ruling options. */
export const withFile = (rulingOptions: object | undefined, load: Partial<CaseFileLoad> = {}) =>
  Promise.resolve(loaded({ caseFile: { question: QUESTION, rulingOptions }, ...load }));

/** The card's heading; the messages under it have some of their own. */
export const heading = () => screen.queryAllByRole("heading", { level: 2 })[0] ?? null;
export const group = () => screen.queryByRole("group", { name: "Vote" });
export const textOf = (element: Element | null) => element?.textContent ?? "";
export const box = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Justification" });
export const write = (text: string) => fireEvent.change(box() as Element, { target: { value: text } });
/** What the card says under its heading, above the answers, but for the justification box. */
export const said = () => {
  const inputs = textOf(group());
  const all = textOf(document.querySelector(".overflow-clip"))
    .slice(textOf(heading()).length)
    .replace(textOf(box()?.parentElement ?? null), "");
  return inputs === "" ? all : all.slice(0, all.lastIndexOf(inputs));
};
const spokenName = (control: Element) =>
  textOf(document.getElementById(control.getAttribute("aria-labelledby") ?? "")).trim();
/** The spoken names of the answers on the card: the ones that can be given now, or the ones that cannot. */
export const answers = (isLive: boolean) =>
  [...document.querySelectorAll<HTMLButtonElement>("button[aria-labelledby], input[type='checkbox']")]
    .filter(({ disabled }) => disabled !== isLive)
    .map(spokenName);
export const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
export const skeletons = () => document.querySelectorAll(".overflow-clip .animate-pulse").length;
/** Whether the card's head is violet, with a light title on it. */
export const isViolet = () => {
  const isLight = heading()?.classList.contains("text-klerosUIComponentsLightPurple");
  expect(document.querySelector(".bg-klerosUIComponentsVioletPurple") !== null).toBe(isLight);
  return isLight;
};

/** The texts that explain a control, in the order a screen reader gives them. */
export const explains = (control: Element | null) =>
  (control?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => textOf(document.getElementById(id)))
    .filter((text) => text !== "");

/** The window that shows an answer before it is sent. */
export const check = () => screen.queryByRole("dialog", { name: "Check your vote" });
/** Presses a button of that window. */
export const pressIn = (name: string) =>
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
/** Presses its button that votes, which takes no press for a moment after the opening. */
export const confirm = async () => {
  await pass(500);
  pressIn("Vote");
  await pass(0);
};
/** Gives an answer and confirms it. */
export const vote = async (name: string) => {
  press(name);
  await pass(0);
  await confirm();
};
