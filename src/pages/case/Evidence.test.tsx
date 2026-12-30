import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IPFS_GATEWAY, type CaseFileLoad, type EvidenceList } from "../../core/index.ts";
import { ARBITRABLE, disputeAnswers } from "../../core/testing/dashboard-fixture.ts";
import { disputeLog, evidenceLog, metaEvidenceLog, providerErrors, topic0 } from "../../core/testing/log-fixture.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import {
  QueryProvider,
  ServicesProvider,
  type CaseEvidence,
  type CaseSnapshot,
  type ShownEvidence,
} from "../../data/index.ts";
import { A, CASE, GATEWAY, loaded, MINUTE, model, OPENED, pass, SUBGRAPH, world } from "../../test/case/caseWorld.ts";
import { courts, openCase } from "../../test/case/openCase.tsx";
import { REFUSED_LINKS } from "../../test/creatorLinks.ts";
import { deferred } from "../../test/deferred.ts";
import { installIntersectionObserver, watchedOptions } from "../../test/safe-content/intersectionObserver.ts";
import { installMarkdownWorker, markdownWorkers } from "../../test/safe-content/markdownWorker.ts";
import { recordOpened } from "../../test/safe-content/openedAddresses.ts";
import { png } from "../../test/safe-content/pictureFiles.ts";
import { Evidence } from "./Evidence.tsx";
import { EvidenceItem } from "./EvidenceItem.tsx";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const ALICE = "0xab5801a7d398351b8be11c439e05c5b3259aec9b";
const SHORT = "0xab58…ec9b";
/** A file's address (no real content id). */
const fileUri = (name: string | number) => `/ipfs/Qm${"e".repeat(44)}/${name}.json`;
const KLEROS_LIQUID = addresses[1].klerosLiquid;

interface Submission {
  readonly uri: string;
  readonly block: number;
  readonly logIndex?: number;
  /** The index's sender and time; `null`: the index has no row of it. */
  readonly row?: { readonly sender?: unknown; readonly creationTime?: unknown } | null;
}

/** What the index, the file server and the chain answer. */
let web: {
  rows: object[] | "down";
  /** Each file's body by its address, or what makes its answer; one that is not here cannot be downloaded. */
  readonly files: Map<string, unknown>;
  /** Runs before each answer: a promise holds it. */
  before: ((what: string) => Promise<void> | void) | undefined;
  /** Every request but the courts' policies: "index", or a method and an address. */
  readonly asked: string[];
};
let opened: ReturnType<typeof recordOpened>;
let w: ReturnType<typeof world>;
/** What was brought into view, and how; jsdom has no layout, nor this function. */
let scrolledTo: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  installIntersectionObserver();
  opened = recordOpened();
  scrolledTo = [];
  Element.prototype.scrollIntoView = function (options) {
    scrolledTo.push(`${(options as ScrollIntoViewOptions).block} ${this.textContent}`);
  };
  web = { rows: [], files: new Map(), before: undefined, asked: [] };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const isIndex = url === SUBGRAPH && String(init?.body).includes("evidenceGroup");
    const address = url.replace(GATEWAY, "");
    const what = isIndex ? "index" : `${init?.method ?? "GET"} ${address}`;
    if (!/general|technical/.test(url)) web.asked.push(what);
    await web.before?.(what);
    if (isIndex && web.rows !== "down")
      return Response.json({ data: { dispute: { evidenceGroup: { evidence: web.rows } } } });
    const body = isIndex ? undefined : web.files.get(address);
    if (body === undefined) throw new TypeError("Failed to fetch");
    return typeof body === "function" ? (body as () => Response)() : Response.json(body);
  });
  w = world([...disputeAnswers(model()), ...courts()]);
  w.node.logs.push(
    metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 0n, uri: fileUri("case"), block: 100, logIndex: 0 }),
    disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KLEROS_LIQUID,
      disputeId: CASE,
      metaEvidenceId: 0n,
      evidenceGroupId: 5n,
      block: 200,
      logIndex: 1,
    }),
  );
  caseFile({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The case's file, with what it says beside its title. */
function caseFile(fields: object, load: Partial<CaseFileLoad> = {}) {
  core.loadCaseFile.mockReset().mockResolvedValue(loaded({ caseFile: { title: "Case", ...fields }, ...load }));
}

/** Puts submissions on the chain and in the index. */
function submit(...submissions: readonly Submission[]) {
  for (const { uri, block, logIndex = 2, row } of submissions) {
    const place = { block, logIndex, emitter: ARBITRABLE, arbitrator: KLEROS_LIQUID, evidenceGroupId: 5n };
    w.node.logs.push(evidenceLog({ ...place, party: ALICE, uri }));
    if (web.rows !== "down" && row !== null)
      web.rows.push({ URI: uri, sender: ALICE, creationTime: String(1_700_000_000 + block), ...row });
  }
}

/** One submission with this file. */
function submitFile(name: string | number, block: number, file: unknown, row?: Submission["row"]) {
  web.files.set(fileUri(name), file);
  submit({ uri: fileUri(name), block, row });
}
const many = (count: number, first = 210) => {
  for (let n = 0; n < count; n++) submitFile(n, first + n, { title: `Item ${n}` });
};

/** Makes the chain's evidence log read fail. */
const evidenceReadFails = (error: () => Error) => {
  w.node.before = ({ method, topics }) => {
    if (method === "eth_getLogs" && topics?.[0] === topic0.Evidence) throw error();
  };
};

/** Every text sent to be formatted. */
const formattedTexts = () => markdownWorkers().flatMap(({ texts }) => texts);

const head = () => screen.getByRole("button", { name: /^Evidence/ });
/** The whole folding card: the frame's row of the head stands between it and the heading. */
const card = () => head().closest("h2")?.parentElement?.parentElement as HTMLElement;
const text = () => card().textContent ?? "";
const items = () => [...card().querySelectorAll("li")];
const item = (words: string) => items().find(({ textContent }) => textContent?.includes(words)) as HTMLElement;
const titles = () => items().map((entry) => entry.querySelector("h3")?.textContent ?? entry.textContent);
const press = async (name: string | RegExp) => {
  fireEvent.click(within(card()).getByRole("button", { name }));
  await pass(0);
};

const key = async (name: string) => {
  fireEvent.keyDown(head(), { key: name });
  fireEvent.keyUp(head(), { key: name });
  await pass(0);
};

/** Opens the case's page, and its evidence; the last read there is of the files. */
async function openEvidence() {
  const view = await openCase(w);
  await press(/^Evidence/);
  await pass(1_000);
  return view;
}

/** The visitor comes back to the tab a minute later. */
async function comeBack() {
  await pass(MINUTE);
  act(() => void window.dispatchEvent(new Event("visibilitychange")));
  await pass(1_000);
}

const INCOMPLETE = "Some evidence may be missing from this list.";
const REFRESH = " Refresh the page to check again.";
const files = () => web.asked.filter((what) => what.includes("/ipfs/"));

describe("the evidence card", () => {
  it("is closed at first, reads no file until it opens, and opens and closes with Enter and Space", async () => {
    submitFile("one", 210, { title: "One" });
    await openCase(w);
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(text()).toBe("Evidence (1)");
    expect(web.asked).toEqual(["index"]);
    await key("Enter");
    expect(head().getAttribute("aria-expanded")).toBe("true");
    expect(titles()).toEqual(["One"]);
    expect(files()).toEqual([`GET ${fileUri("one")}`]);
    await key(" ");
    expect(text()).toBe("Evidence (1)");
  });

  it("has its headings under the page's one h1, none skipped", async () => {
    submitFile("one", 210, { title: "One" });
    await openEvidence();
    expect(screen.getAllByRole("heading").map(({ tagName, textContent }) => `${tagName} ${textContent}`)).toEqual([
      "H1 Case Details",
      "H2 Case",
      "H2 Evidence (1)",
      "H3 One",
      "H2 What is your decision?",
      "H2 Dispute History (Current Round: 1)",
    ]);
  });

  it("stays open when it was opened while the case itself loads", async () => {
    submitFile("one", 210, { title: "One" });
    const read = deferred<undefined>();
    w.node.before = () => read.promise;
    await openCase(w);
    await press("Evidence");
    expect(card().querySelector(".animate-pulse")).toBeTruthy();
    w.node.before = undefined;
    read.resolve(undefined);
    await pass(1_000);
    expect(titles()).toEqual(["One"]);
  });

  it("shows each entry's date, sender, title, text and file, newest first", async () => {
    submitFile("one", 210, { title: "First", description: "The first text" });
    submitFile("two", 220, {
      name: "Second",
      fileURI: `/ipfs/Qm${"f".repeat(44)}/proof.pdf`,
      fileTypeExtension: "pdf",
    });
    await openEvidence();
    expect(text()).toBe(
      "Evidence (2)LatestScroll to Bottom " +
        `14 Nov 2023 22:17 UTCSubmitted By: ${SHORT} ↗SecondEvidence file` +
        `14 Nov 2023 22:16 UTCSubmitted By: ${SHORT} ↗FirstThe first text` +
        "StartDispute CreatedScroll to Top ",
    );
    const file = within(item("Second")).getByRole("link", { name: "Evidence file" });
    expect(within(item("Second")).getByText("Evidence file").className).toBe("sr-only");
    fireEvent.click(file);
    // The server did not say what kind of file it is.
    expect(screen.getByRole("dialog").textContent).toContain("proof.pdf");
  });

  it("moves the focus to the other end of the list, and back, with its scroll buttons", async () => {
    submitFile("one", 210, { title: "One" });
    await openEvidence();
    await press("Scroll to Bottom");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Scroll to Top" }));
    await press("Scroll to Top");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Scroll to Bottom" }));
  });
});

describe("the evidence list", () => {
  const shownAfter = async (prepare: () => void) => {
    prepare();
    await openEvidence();
    return text();
  };

  it("while it loads has no number and no words", async () => {
    web.before = () => new Promise(() => undefined);
    expect(await shownAfter(() => undefined)).toBe("Evidence");
    expect(card().querySelector(".animate-pulse")).toBeTruthy();
  });

  it("with nothing in it says that none was submitted, with nothing to scroll to", async () => {
    expect(await shownAfter(() => undefined)).toBe("Evidence (0)No evidence was submitted.");
  });

  it("not checked on the chain says that some may be missing, and what a reload can do", async () => {
    const shown = await shownAfter(() => {
      submitFile("one", 210, { title: "One" });
      evidenceReadFails(providerErrors.throttled);
    });
    expect(shown).toContain(`Evidence (1)LatestScroll to Bottom ${INCOMPLETE}${REFRESH}`);
    expect(titles()).toEqual(["One"]);
    expect(within(card()).queryByRole("button", { name: /^Retry/ })).toBeNull();
  });

  it("not checked on the chain and empty does not say that there is none, nor a number", async () => {
    expect(await shownAfter(() => evidenceReadFails(providerErrors.throttled))).toBe(`Evidence${INCOMPLETE}${REFRESH}`);
  });

  it("the chain can never confirm says no more than that some may be missing", async () => {
    w.node.logs.splice(1, 1);
    expect(await shownAfter(() => undefined)).toBe(`Evidence${INCOMPLETE}`);
  });

  it("with a submission too long to be read says that some may be missing, never that there is none", async () => {
    submit({ uri: "R".repeat(65_536), block: 210 });
    await openEvidence();
    expect(text()).toBe(`Evidence${INCOMPLETE}`);
    submitFile("one", 220, { title: "One" });
    await comeBack();
    expect(text()).toContain(`Evidence (1)LatestScroll to Bottom ${INCOMPLETE}14 Nov`);
  });

  it("without dates says so once, on no entry, and Retry gives each its own again with a newer one first", async () => {
    submitFile("one", 210, { title: "One" });
    submitFile("two", 220, { title: "Two" });
    const { rows } = web;
    web.rows = "down";
    await openEvidence();
    expect(text()).toContain("Scroll to Bottom Submission dates could not load.");
    expect(text()).not.toContain("Date not available");
    expect(text()).not.toContain("UTC");
    const asked = files();
    web.rows = rows;
    submitFile("three", 230, { title: "Three" }, { creationTime: "1700000300" });
    await press("Retry dates");
    await pass(1_000);
    expect(text()).not.toContain("could not load");
    expect(item("One").textContent).toMatch(/^14 Nov 2023 22:16 UTC.*One$/);
    expect(item("Two").textContent).toMatch(/^14 Nov 2023 22:17 UTC.*Two$/);
    expect(files().filter((file) => asked.includes(file))).toEqual(asked);
  });
});

describe("Dispute Created", () => {
  it("stands under all entries when each came after the case", async () => {
    submitFile("one", 200, { title: "One" });
    await openEvidence();
    expect(titles()).toEqual(["One"]);
    expect(text()).toContain("StartDispute CreatedScroll to Top");
    // A wider gap would break "Dispute Created" into two lines at 360 px.
    expect(screen.getByText("Start").parentElement?.classList).toContain("gap-2");
  });

  it("stands before the entries from before the case, by block and by place in the block", async () => {
    submitFile("before", 150, { title: "Before" });
    web.files.set(fileUri("same"), { title: "Same block, before" });
    submit({ uri: fileUri("same"), block: 200, logIndex: 0 });
    submitFile("after", 210, { title: "After" });
    await openEvidence();
    expect(titles()).toEqual(["After", "Dispute Created", "Same block, before", "Before"]);
    expect(text()).toContain("StartScroll to Top");
  });

  it("divides the entries of its own block", async () => {
    web.files.set(fileUri("early"), { title: "Same block, before" });
    submit({ uri: fileUri("early"), block: 200, logIndex: 0 });
    submitFile("late", 200, { title: "Same block, after" });
    await openEvidence();
    expect(titles()).toEqual(["Same block, after", "Dispute Created", "Same block, before"]);
  });

  it("has its place also in a case whose file the chain does not have", async () => {
    w.node.logs.shift();
    submitFile("before", 150, { title: "Before" });
    submitFile("after", 210, { title: "After" });
    await openEvidence();
    expect(titles()).toEqual(["After", "Dispute Created", "Before"]);
  });

  it("stands under all entries while the case's place on the chain is not known", async () => {
    w.node.logs.pop();
    submitFile("before", 150, { title: "Before" });
    await openEvidence();
    expect(titles()).toEqual(["Before"]);
    expect(text()).toContain("StartDispute Created");
  });

  it("stands at the head of page 2 when that page's first entry is the first from before the case", async () => {
    for (let n = 0; n < 2; n++) submitFile(`early ${n}`, 110 + n, { title: `Early ${n}` });
    many(100);
    await openEvidence();
    expect(text()).not.toContain("Dispute Created");
    await press("2");
    await pass(1_000);
    expect(titles()).toEqual(["Dispute Created", "Early 1", "Early 0"]);
    expect(text()).toContain("StartScroll to Top");
  });
});

describe("a list of more than 100", () => {
  const pager = () => screen.queryByRole("navigation", { name: "Evidence pages" });
  const step = async (direction: "back" | "forth") => {
    const buttons = within(pager() as HTMLElement).getAllByRole("button");
    fireEvent.click(buttons.at(direction === "back" ? 0 : -1) as HTMLElement);
    await pass(1_000);
  };

  it("has no pager at 100", async () => {
    many(100);
    await openEvidence();
    expect(items()).toHaveLength(100);
    expect(pager()).toBeNull();
  });

  it("has pages that reach every entry its title counts, and stop at both ends", async () => {
    many(103);
    await openEvidence();
    expect(text()).toContain("Evidence (103)");
    expect(titles()).toEqual(Array.from({ length: 100 }, (_, n) => `Item ${102 - n}`));
    expect(text()).not.toMatch(/Start|Dispute Created/);
    await step("back");
    expect(titles()[0]).toBe("Item 102");
    await step("forth");
    expect(titles()).toEqual(["Item 2", "Item 1", "Item 0"]);
    expect(text()).toContain("StartDispute Created");
    expect(text()).not.toContain("Latest");
    await step("forth");
    expect(titles()).toEqual(["Item 2", "Item 1", "Item 0"]);
    await step("back");
    expect(titles()[0]).toBe("Item 102");
  });

  it("brings the head of the list into view with each page", async () => {
    many(101);
    await openEvidence();
    expect(scrolledTo).toEqual([]);
    await step("forth");
    await step("back");
    // Page 1 says "Latest" there; each time it is the row of the page that comes.
    expect(scrolledTo).toEqual(["nearest Scroll to Bottom ", "nearest LatestScroll to Bottom "]);
  });

  it("moves nothing when the number of the page on screen is pressed, before a page change and after it", async () => {
    many(101);
    await openEvidence();
    await press("1");
    expect(scrolledTo).toEqual([]);
    await press("2");
    await press("2");
    expect(scrolledTo).toHaveLength(1);
  });

  it("shows its last page when the one on screen is gone from a newer list", async () => {
    // No file is read for an address that is too long.
    const listOf = (count: number): CaseEvidence => ({
      data: {
        entries: Array.from({ length: count }, (_, n) => ({
          uri: undefined,
          uriTooLong: true,
          submittedAt: String(1_700_000_000 - n * 60),
          submittedBy: ALICE,
          hasSubgraphRow: true,
        })),
        pageCount: Math.ceil(count / 100),
      } as unknown as EvidenceList,
      isPending: false,
      isError: false,
      errorTitle: "",
      onRetry: vi.fn(),
      incomplete: undefined,
      onRetryDates: undefined,
    });
    const snapshot = { chainId: 1, disputeId: CASE } as CaseSnapshot;
    const tree = (count: number) => (
      <QueryProvider client={w.client}>
        <ServicesProvider services={w.services}>
          <Evidence
            snapshot={snapshot}
            evidence={listOf(count)}
            shown={undefined}
            isOpen
            onOpenChange={vi.fn()}
            onError={vi.fn()}
          />
        </ServicesProvider>
      </QueryProvider>
    );
    const { rerender } = render(tree(101));
    await press("2");
    expect(items()).toHaveLength(1);
    rerender(tree(100));
    await pass(0);
    expect(items()).toHaveLength(100);
    expect(text()).toContain("Latest");
    // Only the press moved the view.
    expect(scrolledTo).toHaveLength(1);
  });

  it("stays on page 2 when a new entry moves one there, and asks for that one's file alone", async () => {
    many(102);
    await openEvidence();
    await press("2");
    await pass(1_000);
    expect(titles()).toEqual(["Item 1", "Item 0"]);
    submitFile("new", 500, { title: "New" });
    web.asked.length = 0;
    await comeBack();
    expect(text()).toContain("Evidence (103)");
    expect(titles()).toEqual(["Item 2", "Item 1", "Item 0"]);
    expect(web.asked).toEqual(["index", `GET ${fileUri(2)}`]);
  });
});

describe("an entry", () => {
  it("shows as soon as its own file arrives, while another is still on its way", async () => {
    submitFile("slow", 220, { title: "Slow" });
    submitFile("quick", 210, { title: "Quick" });
    const held = deferred<undefined>();
    web.before = (what) => (what.includes("slow") ? held.promise : undefined);
    await openEvidence();
    expect(titles()[1]).toBe("Quick");
    expect(items()[0]?.querySelector(".animate-pulse")).toBeTruthy();
    expect(items()[0]?.textContent).toBe(`14 Nov 2023 22:17 UTCSubmitted By: ${SHORT} ↗`);
    held.resolve(undefined);
    await pass(0);
    expect(titles()).toEqual(["Slow", "Quick"]);
  });

  it("is not asked for or formatted again when the visitor comes back", async () => {
    submitFile("one", 210, { title: "One", description: "Some **text**" });
    await openEvidence();
    expect(within(item("One")).getByText("text").tagName).toBe("STRONG");
    const formatted = formattedTexts();
    web.asked.length = 0;
    await comeBack();
    expect(web.asked).toEqual(["index"]);
    expect(formattedTexts()).toEqual(formatted);
  });

  it("shows a title and a text that are numbers", async () => {
    submitFile("one", 210, { title: 2023, description: 17 });
    await openEvidence();
    expect(item("2023").textContent).toMatch(/↗202317$/);
  });

  it("whose file did not load says so, and Reload asks for that file alone", async () => {
    submitFile("one", 210, undefined);
    submitFile("two", 220, { title: "Two" });
    submitFile("three", 230, undefined);
    await openEvidence();
    expect(screen.getAllByRole("button", { name: "Reload this evidence" })).toHaveLength(2);
    expect(titles()[1]).toBe("Two");
    web.files.set(fileUri("one"), { title: "One" });
    web.asked.length = 0;
    fireEvent.click(within(items()[2] as HTMLElement).getByRole("button", { name: "Reload this evidence" }));
    await pass(1_000);
    expect(web.asked).toEqual([`GET ${fileUri("one")}`]);
    expect(titles()[2]).toBe("One");
    expect(items()[0]?.textContent).toContain("This evidence did not load.");
  });

  it.each([
    ["is too large", () => new Response("x".repeat(65_537)), "This evidence file is too large to show."],
    ["is not JSON", () => new Response("<html>"), "This file is not in the evidence format."],
    ["is a list", ["x"], "This file is not in the evidence format."],
    ["has a title that is no text", { title: {} }, "This file is not in the evidence format."],
    ["has nothing to show", { other: "x" }, "This file is not in the evidence format."],
  ])("whose file %s says so, with no Reload, and the others stay", async (_what, file, words) => {
    submitFile("bad", 210, file);
    submitFile("good", 220, { title: "Good" });
    await openEvidence();
    expect(items()[1]?.textContent).toBe(`14 Nov 2023 22:16 UTCSubmitted By: ${SHORT} ↗${words}`);
    expect(titles()[0]).toBe("Good");
    expect(screen.queryByRole("button", { name: /Reload/ })).toBeNull();
  });

  it.each([
    ["too long", `/ipfs/${"x".repeat(9_000)}`],
    ["blank", "  "],
  ])("whose address is %s says that it has none, and asks for nothing", async (_what, uri) => {
    submit({ uri, block: 210 });
    await openEvidence();
    expect(text()).toContain("This evidence has no readable address.");
    expect(files()).toEqual([]);
  });

  it("links its sender to the explorer of the case's own chain", () => {
    const entry = { uri: undefined, submittedAt: undefined, submittedBy: ALICE, hasSubgraphRow: true };
    const file = { data: { state: "too-large" }, isPending: false, isError: false, errorTitle: "", onRetry: vi.fn() };
    render(
      <EvidenceItem
        chainId={100}
        item={{ entry, file: file as ShownEvidence["file"] }}
        shown={undefined}
        datesFailed={false}
        onError={vi.fn()}
      />,
    );
    expect(screen.getByRole("link", { name: SHORT }).getAttribute("href")).toBe(
      `https://gnosis.blockscout.com/address/${ALICE}`,
    );
  });

  it("names its sender as the case file does, marked, always with the address", async () => {
    caseFile({ aliases: { [ALICE.toUpperCase().replace("0X", "0x")]: "Requester", [A]: "Someone else" } });
    submitFile("one", 210, { title: "One" });
    await openEvidence();
    expect(item("One").textContent).toContain(`Submitted By: Requester (name from the case file), ${SHORT}`);
    const link = within(item("One")).getByRole("link", { name: SHORT });
    expect(link.getAttribute("href")).toBe(`https://etherscan.io/address/${ALICE}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(fireEvent.click(link)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["not a list", "Requester"],
    ["no name", { [ALICE]: 5 }],
    ["a blank name", { [ALICE]: " " }],
  ])("shows the address alone when the case file's names are %s", async (_what, aliases) => {
    caseFile({ aliases });
    submitFile("one", 210, { title: "One" });
    await openEvidence();
    expect(item("One").textContent).toContain(`Submitted By: ${SHORT}`);
  });

  it.each([5, "0xab58", '<img src=x onerror="alert(1)">'])(
    "with %j for a sender says that it cannot be read, with no link, and the others stay",
    async (sender) => {
      // A list checked on the chain takes the sender from there.
      evidenceReadFails(providerErrors.throttled);
      submitFile("bad", 210, { title: "Bad" }, { sender });
      submitFile("good", 220, { title: "Good" });
      await openEvidence();
      expect(item("Bad").textContent).toBe("14 Nov 2023 22:16 UTCSender not readableBad");
      expect(within(item("Bad")).queryByRole("link")).toBeNull();
      expect(item("Good").textContent).toContain(SHORT);
    },
  );

  it.each(["", "soon", "-1", "9".repeat(30), 1_700_000_210])(
    "with %j for a time has no date, and the others keep theirs",
    async (creationTime) => {
      submitFile("bad", 210, { title: "Bad" }, { creationTime });
      submitFile("good", 220, { title: "Good" });
      await openEvidence();
      expect(item("Bad").textContent).toMatch(/^Date not availableSubmitted By/);
      expect(item("Good").textContent).toMatch(/^14 Nov 2023 22:17 UTC/);
    },
  );
});

describe("the text of evidence", () => {
  it("is formatted, its links open after the warning, and a picture in it is its link", async () => {
    const picture = `/ipfs/Qm${"c".repeat(44)}/proof.png`;
    web.files.set(picture, () => new Response(png(64, 64), { headers: { "content-type": "image/png" } }));
    submitFile("one", 210, {
      title: "**One** [x](https://site.invalid/title)",
      description: `**Bold** and [the rules](https://site.invalid/rules).\n\n![x](https://pictures.invalid/a.png)\n\n![x](ipfs:/${picture.replace("/ipfs", "")})`,
    });
    await openEvidence();
    await pass(1_000);
    const one = within(item("One"));
    expect(one.getByRole("heading").textContent).toBe("**One** [x](https://site.invalid/title)");
    expect(one.getByText("Bold").tagName).toBe("STRONG");
    expect(one.getAllByRole("link").map((link) => link.textContent?.replace(" ↗", ""))).toEqual([
      SHORT,
      "the rules",
      "Image from pictures.invalid",
      "Open the file",
    ]);
    expect(card().querySelector("img, [src]")).toBeNull();
    expect(watchedOptions()).toEqual([]);
    // Of the picture on the file server only the type is asked, as for every link to a file there.
    expect(files()).toEqual([`GET ${fileUri("one")}`, `HEAD ${DEFAULT_IPFS_GATEWAY}${picture}`]);
    fireEvent.click(one.getByRole("link", { name: "the rules" }));
    expect(screen.getByRole("dialog").textContent).toContain("https://site.invalid/rules");
    expect(opened).toEqual([]);
  });

  it("has the line breaks its writer made", async () => {
    submitFile("one", 210, { title: "One", description: "1 Example Street\nExample Town" });
    await openEvidence();
    await pass(1_000);
    const words = within(item("One")).getByText(/Example Street/);
    expect(words.textContent).toBe("1 Example Street\nExample Town");
    expect(words.closest(".whitespace-pre-line")).not.toBeNull();
  });

  it.each(["javascript:alert(1)", "https://site.invalid/a.pdf"])(
    "with %s for its file shows the address, with no link",
    async (fileURI) => {
      submitFile("one", 210, { title: "One", fileURI });
      await openEvidence();
      expect(item("One").textContent).toContain(`This file link was not accepted: “${fileURI}”`);
      expect(within(item("One")).getAllByRole("link")).toHaveLength(1);
    },
  );
});

describe("a submission that is not a file", () => {
  const SUBMITTED = [
    ...["**bold** _it_ `code` ~~no~~", "# Heading", "- a\n- b\n\n1. c", "> quote", "```\ncode\n```"],
    ...["[words](https://site.invalid/a)", "[words][1]\n\n[1]: https://site.invalid/a", "<https://site.invalid/a>"],
    ...["![x](https://site.invalid/a.png)", "![x](data:image/png;base64,AAAA)", "| a | b |\n|---|---|\n| c | d |"],
    ...["<b>bold</b>", "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "&lt;b&gt; &amp;"],
    ...['<a href="https://site.invalid/a">x</a>', '<iframe src="https://site.invalid/a"></iframe>'],
    ...["https://site.invalid/a", "http://site.invalid/a", "//site.invalid/a", "www.site.invalid", "/1/courts"],
    ...["mailto:a@site.invalid", "a@site.invalid", "ipfs://not-an-id", "/ipfs/short/a.json"],
    ...REFUSED_LINKS,
  ];

  it("is its own characters, never a link, a picture or formatted", async () => {
    for (const [n, uri] of SUBMITTED.entries()) submit({ uri, block: 210 + n });
    await openEvidence();
    const labels = screen.getAllByText("Not a file: this is what was submitted");
    const boxes = labels.map((label) => label.nextElementSibling as HTMLElement).reverse();
    expect(boxes.map((box) => box.textContent)).toEqual(SUBMITTED);
    for (const box of boxes) expect(box.childElementCount, box.textContent ?? "").toBe(0);
    // Each entry's one link is its sender's.
    for (const entry of items()) {
      expect(entry.querySelectorAll("a, [role=link], img, iframe"), entry.textContent ?? "").toHaveLength(1);
      expect(within(entry).getByRole("link").textContent).toContain(SHORT);
    }
    expect(files()).toEqual([]);
  });
});
