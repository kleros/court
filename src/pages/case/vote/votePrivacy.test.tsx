import { flush, getIsolationScope } from "@sentry/browser";
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { DERIVED_KEY_MESSAGE, type CaseFileLoad } from "../../../core/index.ts";
import { justificationOracle } from "../../../core/testing/justification-oracle.ts";
import { initSentry, reportRenderError } from "../../../shell/sentry.ts";
import { A, MINUTE, OPENED, pass } from "../../../test/case/caseWorld.ts";
import { serve } from "../../../test/case/openCase.tsx";
import { check, confirm, openVote, pressIn, said, withFile } from "../../../test/case/voteCard.tsx";
import { voteHash } from "../../../test/data/voteServices.tsx";
import { sentEvents } from "../../../test/sentry/stubTransport.ts";
import { namesOf } from "../../../test/ui/attributes.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../../env.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../env.ts")>();
  return (await import("../../../test/case/caseEnv.ts")).mockedEnv({
    ...original,
    env: { ...original.env, sentryDsn: "https://testpublickey@sentry.invalid/42" },
  });
});
vi.mock("@sentry/browser", async (importOriginal) =>
  (await import("../../../test/sentry/stubTransport.ts")).withStubTransport(
    await importOriginal<typeof import("@sentry/browser")>(),
  ),
);

const REASON = "The parcel stood in the hall for a week.";
const { derivedSecret } = justificationOracle;
const { notRegistered, confirmSignature } = justificationOracle.registration;

/** The attributes that the reporter's trail of clicks keeps. */
const IN_TRAIL = ["id", "class", "aria-label", "type", "name", "title", "alt"];
/** All that the page may name its parts with, and the types of its buttons: the same for every answer. */
const FIXED = [
  "Vote",
  "Answer",
  "About Refuse to Arbitrate",
  "number-display",
  "Check your vote",
  "Close",
  "Loading",
  "Dismiss",
  "button",
  "submit",
];

let network: typeof fetch = () => Promise.reject(new Error("No network."));
let watched: typeof fetch;

beforeAll(() => {
  // The page's fetch is in place before Sentry starts, as the browser's is, so the SDK wraps this one.
  vi.stubGlobal("fetch", ((...request) => network(...request)) as typeof fetch);
  initSentry();
  watched = fetch;
});

// A case that ran into its limit still runs, with the page and the clock of any after it, so those are skipped.
let last: AbortSignal | undefined;
beforeEach(({ signal, skip }) => {
  skip(last?.aborted === true, "An earlier case ran into its limit.");
  last = signal;
});

const LIST = { type: "single-select", titles: Array.from({ length: 214 }, (_, place) => `Spice ${place + 1}`) };

/** By a letter, because a test's name and what it reports name no answer: one of a list, a number, the court's own. */
it.each<[vote: string, rulingOptions: object, answer: string | undefined, name: string, ruling: bigint, words: RegExp]>(
  [
    ["A", LIST, undefined, "Answer 213, Spice 213", 213n, /spice|\b21[23]\b/i],
    ["B", { type: "uint", precision: 0 }, "918273", "Submit", 918_274n, /918[,.]?27[34]/],
    ["C", LIST, undefined, "Refuse to Arbitrate / Invalid, answer 0", 0n, /arbitrate \/ invalid|(answer|ruling)\D?0/i],
  ],
)(
  "the words and the number of vote %s's answer are in no log, no error report, no query and no attribute",
  async (letter, options, typed, name, ruling, words) => {
    getIsolationScope().clearBreadcrumbs();
    const before = sentEvents().length;
    vi.useFakeTimers({ now: OPENED * 1000 });
    /** Every time the console was written to; the reporter keeps that too. */
    const logged = (["log", "info", "debug", "warn", "error"] as const).map((level) => vi.spyOn(console, level));
    core.loadCaseFile.mockImplementation(() => withFile(options));
    serve();
    const served = fetch;
    let saves = 0;
    network = (url, init) => {
      if (!String(url).endsWith("/put-justification")) return served(url, init);
      saves += 1;
      return Promise.resolve(
        saves === 1 ? Response.json({ error: notRegistered }, { status: 400 }) : Response.json({}),
      );
    };
    vi.stubGlobal("fetch", watched);
    const seen: string[] = [];
    const names: string[] = [];
    const look = () => {
      for (const element of document.querySelectorAll("*"))
        for (const attribute of IN_TRAIL) seen.push(element.getAttribute(attribute) ?? "");
      names.push(...namesOf(document.body));
    };

    const { w, at, transactions, view } = await openVote({
      items: {},
      changes: { numberOfChoices: 2n ** 256n - 1n },
      answers: {
        sign: async ({ message }) => (message === DERIVED_KEY_MESSAGE ? derivedSecret : confirmSignature),
        send: async () => {
          look();
          w.set(at(2, [{ account: A, voted: true, choice: ruling }]));
          return voteHash(1);
        },
      },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Justification" }), { target: { value: REASON } });
    if (typed !== undefined)
      fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: typed } });
    look();
    /** Presses the answer, looked for by its name in its own row: naming every button of the list takes a second. */
    const pressAnswer = () => {
      const row = [...document.querySelectorAll("button")].find(({ textContent }) => textContent.includes(name));
      fireEvent.click(within(row?.parentElement ?? document.body).getByRole("button", { name }));
    };
    pressAnswer();
    await pass(0);
    look();
    expect(check()?.textContent).toMatch(words);
    pressIn("Back");
    pressAnswer();
    await pass(0);
    await confirm();
    await pass(MINUTE);
    expect([said().includes("Vote sent."), saves, transactions.length]).toEqual([true, 2, 1]);
    look();
    expect(logged.flatMap(({ mock }) => mock.calls)).toEqual([]);

    // A message of its own, because the SDK drops a report that repeats the last one.
    reportRenderError(new Error(`After vote ${letter}`), { componentStack: "" });
    vi.useRealTimers();
    await flush(2000);
    const [event] = sentEvents().slice(before) as { breadcrumbs?: { category: string; message?: string }[] }[];
    const trail = event?.breadcrumbs ?? [];
    const clicks = trail.filter(({ category }) => category === "ui.click").map(({ message = "" }) => message);
    // The answer, Back, the answer and Vote; the justification.
    expect(clicks).toHaveLength(4);
    expect(trail.map(({ category }) => category)).toContain("fetch");
    for (const click of clicks) for (const [, value = ""] of click.matchAll(/="([^"]*)"/g)) names.push(value);
    expect(names.filter((name) => !FIXED.includes(name))).toEqual([]);

    const written = (value: unknown) =>
      JSON.stringify(value, (_key, part: unknown) => (typeof part === "bigint" ? String(part) : part));
    const queries = w.client.getQueryCache().getAll();
    for (const [place, text] of [
      ["report", written(event)],
      ["query", written(queries.map(({ queryKey }) => queryKey))],
      ["attribute", written(seen)],
    ] as const)
      for (const secret of [words, REASON, derivedSecret, confirmSignature, transactions[0] as string])
        expect([place, typeof secret === "string" ? text.includes(secret) : secret.test(text)]).toEqual([place, false]);
    view.unmount();
    vi.restoreAllMocks();
  },
);
