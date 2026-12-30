import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REVIEWED_DISPLAYS } from "../../core/evidence-display-list.ts";
import type { CaseFileLoad } from "../../core/index.ts";
import { disputeAnswers } from "../../core/testing/dashboard-fixture.ts";
import { at, calls, GATEWAY, loaded, MINUTE, model, OPENED, pass, world } from "../../test/case/caseWorld.ts";
import { BINDING, CREATED, ruled, voted } from "../../test/case/decidedCase.ts";
import { courts, fileUri, openCase, serve } from "../../test/case/openCase.tsx";
import { deferred } from "../../test/deferred.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { FrameLayout, StrokeIcon, type StrokeIconProps } from "../../ui/index.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const FILE = {
  title: "The case's title",
  description: "What happened, see [the rules](https://rules.invalid/all)",
  rulingOptions: { type: "single-select", titles: ["Pay", "Do not pay"] },
};

async function openWith(fields: object, load: Partial<CaseFileLoad> = {}, disputes = disputeAnswers(model())) {
  serve();
  core.loadCaseFile.mockReset().mockResolvedValue(loaded({ caseFile: { ...FILE, ...fields }, ...load }));
  return openCase(world([...disputes, ...courts()]));
}
/** Whether the icon in a link is this one. */
function showsIcon(link: HTMLElement, name: StrokeIconProps["name"]) {
  const icon = render(<StrokeIcon name={name} />).container.querySelector("svg");
  return link.querySelector("svg")?.innerHTML === icon?.innerHTML;
}
const frame = () => screen.queryByTitle("Evidence display");
/** Presses a link and gives the text of the leaving warning it opens. */
const warningOf = (link: string) => {
  fireEvent.click(screen.getByRole("link", { name: link }));
  return screen.getByRole("dialog").textContent;
};

describe("the evidence display of a case", () => {
  const PAGE = fileUri("d", "index.html");
  const [LISTED = ""] = REVIEWED_DISPLAYS;
  const showButton = () => screen.queryByRole("button", { name: "Show the page" });
  const press = () => fireEvent.click(showButton() as HTMLElement);

  /** The page's HTML has these parts, in this order. */
  const expectInOrder = (...parts: readonly string[]) => {
    const places = parts.map((part) => document.body.innerHTML.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  };

  it("that Kleros reviewed is framed at once, for any contract, between the description and the documents", async () => {
    await openWith({
      evidenceDisplayInterfaceURI: `/ipfs/${LISTED}`,
      arbitrableInterfaceURI: "https://app.example.org/tag/1",
    });
    expect(frame()?.getAttribute("src")?.startsWith(`${GATEWAY}/ipfs/${LISTED}?`)).toBe(true);
    expect(showButton()).toBeNull();
    expect(document.body.textContent).not.toMatch(/Kleros has not checked it|a page on another website/);
    expectInOrder("What happened", "<iframe", "Go to the Arbitrable");
  });

  it("that Kleros did not review is a line and a button in that place, and framed under a line after the press", async () => {
    await openWith({
      evidenceDisplayInterfaceURI: PAGE,
      arbitrableInterfaceURI: "https://app.example.org/tag/1",
    });
    expect(frame()).toBeNull();
    expectInOrder("What happened", "This case has a page with content", "Show the page", "Go to the Arbitrable");
    press();
    expect(frame()?.getAttribute("src")?.startsWith(`${GATEWAY}${PAGE}?`)).toBe(true);
    expect(showButton()).toBeNull();
    expectInOrder("What happened", "The content below comes from the creator", "<iframe", "Go to the Arbitrable");
  });

  it("has its line at the top of the window while the frame scrolls past, if the column is wide for the text", async () => {
    await openWith({ evidenceDisplayInterfaceURI: PAGE });
    press();
    const line = screen.getByRole("note");
    // Tests draw nothing, so the classes stand for it: the step is measured on the column of line and frame.
    expect([...line.classList]).toEqual(expect.arrayContaining(["@3xs:sticky", "top-0"]));
    expect([...line.classList]).not.toContain("sticky");
    expect([...(line.parentElement?.classList ?? [])]).toContain("@container");
    // The line is held as long as its column is in view, so the frame must be in that column.
    expect(line.parentElement?.contains(frame())).toBe(true);
    // An element around the line that hides its overflow holds it.
    render(
      <FrameLayout header={null}>
        <p>A screen</p>
      </FrameLayout>,
    );
    for (const inside of [line, screen.getByText("A screen")])
      for (let element = inside.parentElement; element; element = element.parentElement)
        expect(element.className).not.toMatch(/overflow-(?!clip)/);
  });

  it("stays in its frame while the case is read again, and asks anew after another case", async () => {
    const both = [7n, 8n].flatMap((disputeId) => disputeAnswers(model({ disputeId })));
    const view = await openWith({ evidenceDisplayInterfaceURI: PAGE }, {}, both);
    /** The case the framed page is told to show. */
    const shownCase = () => {
      const { search } = new URL(frame()?.getAttribute("src") ?? "");
      return JSON.parse(decodeURIComponent(search.slice(1))) as unknown;
    };
    press();
    expect(shownCase()).toMatchObject({ chainID: 1, disputeID: "7" });
    const first = frame();
    await pass(2 * MINUTE);
    expect(frame()).toBe(first);
    act(() => void view.navigate()("/1/cases/8"));
    await pass(0);
    expect(frame()).toBeNull();
    press();
    expect(shownCase()).toMatchObject({ chainID: 1, disputeID: "8" });
    act(() => void view.navigate()(-1));
    await pass(0);
    expect(frame()).toBeNull();
    press();
    expect(shownCase()).toMatchObject({ chainID: 1, disputeID: "7" });
  });

  it("on another website is a link behind the leaving warning, never a frame", async () => {
    await openWith({ evidenceDisplayInterfaceURI: "https://display.example.org/index.html?a=1" });
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).toContain(
      "This case has a page on another website: display.example.org/index.html?a=1",
    );
    expect(warningOf("display.example.org/index.html?a=1")).toContain("https://display.example.org/index.html?a=1");
  });

  it.each([undefined, "", "javascript:alert(1)", "http://display.example.org/"])(
    "is not shown when the file names %o",
    async (evidenceDisplayInterfaceURI) => {
      await openWith({ evidenceDisplayInterfaceURI });
      expect(document.querySelector("iframe")).toBeNull();
      expect(document.body.textContent).not.toContain("another website");
    },
  );

  it("is not shown for a flagged file", async () => {
    await openWith({ evidenceDisplayInterfaceURI: `/ipfs/${LISTED}` }, { fallback: "schema" });
    expect(document.querySelector("iframe")).toBeNull();
    await openWith({ evidenceDisplayInterfaceURI: PAGE }, { fallback: "schema" });
    expect(showButton()).toBeNull();
  });
});

describe("the question's page on reality.eth", () => {
  const LINK = "View on reality.eth";
  const ID = `0x${"5e".repeat(32)}`;
  const PAGE = `https://reality.eth.limo/#!/network/8453/question/0xfa4fcbb87e21ab77ccdfa4d513247dea2be95321-${ID}`;
  const QUESTION = { status: "verified", divergent: false, questionId: ID, title: "Did it happen?" };
  const ASKED = { question: "Did it happen?. In May", realityQuestion: QUESTION };
  const DERIVED: Partial<CaseFileLoad> = { reality: { outcome: "derived" } };
  const DISPLAY = { evidenceDisplayInterfaceURI: `/ipfs/${REVIEWED_DISPLAYS[0]}` };
  const contract = disputeAnswers(model({ arbitrated: "0x66b796B2b0b811b9a2Ae6960546AC2806C158800" }));
  const link = () => screen.queryByRole("link", { name: LINK });

  it.each([
    ["a page that Kleros reviewed", DISPLAY],
    ["a page that Kleros did not review", { evidenceDisplayInterfaceURI: fileUri("d", "index.html") }],
    ["a page on another website", { evidenceDisplayInterfaceURI: "https://display.example.org/" }],
    ["no page", {}],
  ])("is one link in the place of the page, behind the leaving warning, for a file with %s", async (_name, page) => {
    await openWith({ ...ASKED, ...page, arbitrableInterfaceURI: "https://app.example.org/" }, DERIVED, contract);
    expect(screen.getAllByRole("link", { name: LINK })).toHaveLength(1);
    expect(link()?.className).toBe(screen.getByRole("link", { name: "Go to the Arbitrable Application" }).className);
    const card = screen.getByRole("heading", { name: "The case's title" }).closest(".overflow-clip")?.textContent;
    expect(card).toMatch(/the rulesView on reality\.ethGo to the Arbitrable Application$/);
    expect(document.querySelector("iframe")).toBeNull();
    expect(warningOf(LINK)).toContain(PAGE);
  });

  it("gives way to the file's page when the question is not verified", async () => {
    await openWith({ ...ASKED, ...DISPLAY, realityQuestion: { ...QUESTION, divergent: true } }, DERIVED, contract);
    expect(link()).toBeNull();
    expect(frame()).not.toBeNull();
  });

  it("gives way to the file's page for a listed contract whose page can find the question", async () => {
    const other = disputeAnswers(model({ arbitrated: "0xF72CfD1B34a91A64f9A98537fe63FBaB7530AdcA" }));
    await openWith({ ...ASKED, ...DISPLAY }, DERIVED, other);
    expect(link()).toBeNull();
    expect(frame()).not.toBeNull();
  });

  it("is not there while the question is looked up, and after a lookup that failed the file's page is", async () => {
    const held = deferred<CaseFileLoad>();
    const failed = {
      reality: { outcome: "unavailable", reason: "rpc-error" },
      caseFile: { ...FILE, ...DISPLAY, realityQuestion: { status: "unavailable", reason: "rpc-error" } },
    } as const;
    serve();
    core.loadCaseFile
      .mockReset()
      .mockReturnValueOnce(held.promise)
      .mockReturnValue(new Promise(() => undefined));
    await openCase(world([...contract, ...courts()]));
    expect(link()).toBeNull();
    expect(frame()).toBeNull();
    held.resolve(loaded(failed));
    await pass(0);
    expect(link()).toBeNull();
    expect(frame()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await pass(0);
    expect(link()).toBeNull();
    expect(frame()).not.toBeNull();
  });
});

describe("the links of a case", () => {
  it("to its court's policies is outlined, with the document icon", async () => {
    await openWith({});
    const link = screen.getByRole("link", { name: "Policies" });
    expect([...link.classList]).toEqual(
      expect.arrayContaining(["border", "border-klerosUIComponentsPrimaryBlue", "text-klerosUIComponentsPrimaryBlue"]),
    );
    expect(showsIcon(link, "document")).toBe(true);
  });

  it("open behind the leaving warning", async () => {
    await openWith({ arbitrableInterfaceURI: "https://app.example.org/tag/1" });
    expect(warningOf("Go to the Arbitrable Application")).toContain("https://app.example.org/tag/1");
  });

  it("to the Dispute Resolver lead to the case on the page's chain", async () => {
    await openWith({
      arbitrableInterfaceURI: "https://resolve.kleros.io/cases/7",
      description: "See [the same case](https://resolve.kleros.io/interact/7)",
    });
    for (const name of ["Go to the Arbitrable Application", "the same case"])
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("https://resolve.kleros.io/1/cases/7");
  });

  it("in the description do too", async () => {
    await openWith({});
    expect(warningOf("the rules")).toContain("https://rules.invalid/all");
  });

  it("show the primary document only when the file names one", async () => {
    const view = await openWith({ fileURI: fileUri("p", "policy.pdf") });
    expect(screen.getByText("Primary Documents")).toBeTruthy();
    view.unmount();
    await openWith({});
    expect(screen.queryByText("Primary Documents")).toBeNull();
  });

  it("end with their words where they are in a column, so the space beside them opens nothing", async () => {
    await openWith({ fileURI: fileUri("p", "policy.pdf") });
    const row = screen.getByRole("link", { name: "Primary Documents" }).parentElement;
    expect([...(row?.classList ?? [])]).toEqual(expect.arrayContaining(["flex-col", "items-start"]));
  });

  it("show the primary document with the icon of the type the file names, behind the leaving warning", async () => {
    await openWith({ fileURI: fileUri("p", "terms"), fileTypeExtension: "pdf" });
    expect(showsIcon(screen.getByRole("link", { name: "Primary Documents" }), "pdf")).toBe(true);
    expect(warningOf("Primary Documents")).toContain(fileUri("p", "terms"));
  });
});

describe("the policies of a case that was appealed", () => {
  const DISPUTE = "disputes(uint256)";
  const PLAIN = "Policies";
  const CURRENT = "Policies of the current court";
  const UNKNOWN = "The court this case started in could not be read.";
  const CHECK_AGAIN = " Refresh the page to check again.";
  const three = { period: 3, rounds: [voted(1n), voted(2n), voted(1n, 1n)] };

  /** A case of three rounds, now in court 2, that was in court 9 when it was created. */
  const moved = () =>
    world([...at(BigInt(CREATED), disputeAnswers(model({ subcourtID: 9n }))), ...courts(), ...ruled(1n, three)]);
  /** Runs `answer` for each read of the case but the first, which is the page's own. */
  const onLaterRead = (w: ReturnType<typeof world>, answer: () => Promise<void>) => {
    let read = 0;
    w.node.before = (request) => (calls(DISPUTE, request) && ++read > 1 ? answer() : undefined);
  };
  const link = () => screen.queryByRole("link", { name: /^Policies/ });
  const card = () => screen.getByRole("heading", { name: "The case's title" }).closest(".overflow-clip");
  const open = (w: ReturnType<typeof world>, load: Partial<CaseFileLoad> = { binding: BINDING }) => {
    serve();
    core.loadCaseFile.mockReset().mockResolvedValue(loaded({ caseFile: FILE, ...load }));
    return openCase(w);
  };

  it("are those of the court it was created in, read at that block; no link stands there until it is known", async () => {
    const w = moved();
    const held = deferred<undefined>();
    onLaterRead(w, () => held.promise);
    await open(w);
    expect(link()).toBeNull();
    expect(card()?.querySelector(".animate-pulse")).not.toBeNull();
    held.resolve(undefined);
    await pass(0);
    expect(link()?.textContent).toBe(PLAIN);
    expect(link()?.getAttribute("href")).toBe("/1/courts/join?court=9");
    expect(w.sent(DISPUTE).map(({ block }) => block)).toContain(`0x${CREATED.toString(16)}`);
    expect(document.body.textContent).toContain("General Court / Technical");
    expect(document.body.textContent).not.toContain(UNKNOWN);
  });

  it("are named as the current court's when the node refuses that block, until Retry", async () => {
    const w = moved();
    onLaterRead(w, () => Promise.reject(new Error("missing trie node")));
    await open(w);
    expect(link()?.textContent).toBe(CURRENT);
    expect(link()?.getAttribute("href")).toBe("/1/courts/join?court=2");
    expect(card()?.querySelector("[role=alert]")?.textContent).toBe(UNKNOWN);
    expect(document.body.textContent).not.toContain(CHECK_AGAIN);
    w.node.before = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Retry the first court" }));
    await pass(0);
    expect(link()?.textContent).toBe(PLAIN);
    expect(link()?.getAttribute("href")).toBe("/1/courts/join?court=9");
  });

  it.each([
    ["cap-reached", UNKNOWN + CHECK_AGAIN],
    ["dispute-log-count", UNKNOWN],
  ] as const)("are too, without Retry, when the chain does not say where it began: %s", async (reason, sentence) => {
    await open(moved(), { status: "unverifiable", reason });
    expect(link()?.textContent).toBe(CURRENT);
    expect(link()?.getAttribute("href")).toBe("/1/courts/join?court=2");
    expect([...document.querySelectorAll("[role=status]")].map(({ textContent }) => textContent)).toContain(sentence);
    expect(screen.queryByRole("button", { name: "Retry the first court" })).toBeNull();
  });
});
