import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PolicyLoad } from "../../core/index.ts";
import {
  amount,
  installCourtWorld,
  loaded,
  openConnected,
  openWithoutWallet,
  params,
  policyUri,
  resetCourtTest,
  SENTINEL,
  standardWorld,
  type CourtReadMocks,
  type CourtWorld,
  warmedJoinClient,
} from "../../test/courts/courtWorld.ts";
import { settle, urlOf } from "../../test/routing/renderRouting.tsx";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { describeConnect } from "../../test/shell/connectSuite.tsx";
import { framedRoutes } from "../../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../../test/wallet/appKitEnvironment.ts";
import { TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";

const core = vi.hoisted(() => ({
  readJuror: vi.fn(),
  readCourtStake: vi.fn(),
  readCourtParams: vi.fn(),
  readSubcourt: vi.fn(),
  readPolicyUri: vi.fn(),
  loadPolicy: vi.fn(),
  readPnkBalance: vi.fn(),
  getBalance: vi.fn(),
  readTokens: vi.fn(),
  readStaking: vi.fn(),
  sendStake: vi.fn(),
}));
const reports = vi.hoisted(() => ({ render: vi.fn(), embedded: vi.fn() }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await import("../../test/courts/coreMocks.ts")).mockedCore(
    await importOriginal<object>(),
    core as unknown as CourtReadMocks,
  ),
  // The send itself: a test proves a press never reaches it.
  sendStake: core.sendStake,
}));

vi.mock("../../shell/sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shell/sentry.ts")>()),
  reportRenderError: reports.render,
  reportEmbeddedWallet: reports.embedded,
}));

const mocks = core as unknown as CourtReadMocks;
let world: CourtWorld;

beforeEach(() => {
  stubOfflineFetch();
  installMarkdownWorker();
  world = standardWorld();
  installCourtWorld(mocks, () => world);
});

afterEach(() => {
  resetCourtTest([...Object.values(core), ...Object.values(reports)]);
});

const page = () => within(screen.getByRole("main"));
/** The picker's field: the library's cascader, named by its label and the court it shows. */
const field = () => page().getByRole("button", { name: /Court$/ });
const fieldText = () => page().getByRole("button", { name: /Court$/ }).textContent;
const terms = () => screen.getByRole("main").querySelector("dl");
const connects = () => page().queryAllByRole("button", { name: /^Connect/ });

/** Waits until the picker shows (the tree read and every name settled). */
async function pickerShown() {
  await waitFor(() => expect(field()).toBeTruthy());
}

describeConnect("Connect Wallet in Join a Court's Stake place", {
  // The court's data already read, so the Stake place shows on the first render, as the suite looks for it then.
  routes: () => framedRoutes(warmedJoinClient(world)),
  control: () => page().getByRole("button", { name: /^Connect/ }),
  queryControl: () =>
    within(screen.getByRole("main", { hidden: true })).queryByRole("button", { name: /^Connect/, hidden: true }),
  path: "/1/courts/join?court=3",
  movedTo: "/100/courts/join",
  drawnWhileWaiting: true,
  reportEmbedded: reports.embedded,
});

describe("Join a Court's picker", () => {
  // The cascader scrolls an opened level into view; jsdom has no scrollBy.
  beforeEach(() => {
    Object.defineProperty(Element.prototype, "scrollBy", { configurable: true, value: () => undefined });
  });

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, "scrollBy");
  });

  it("opens on the General Court with the popover closed", async () => {
    openWithoutWallet("/1/courts/join");
    await pickerShown();
    expect(fieldText()).toContain("General Court");
    expect(screen.queryByRole("treegrid")).toBeNull();
  });

  it("keeps the open popover inside the window from 900 px: at most 768 px wide up to 1280 px, the part's 1152 px from there", async () => {
    openWithoutWallet("/1/courts/join?court=3");
    await pickerShown();
    await userEvent.setup().click(field());
    const tree = await screen.findByRole("treegrid");
    const popover = tree.closest(".border-klerosUIComponentsPrimaryBlue");
    const classes = popover?.className.split(/\s+/) ?? [];
    expect(classes).toEqual(
      expect.arrayContaining(["lg:max-w-3xl", "xl:max-w-6xl", "border-klerosUIComponentsPrimaryBlue"]),
    );
    // The part's own lg:max-w-6xl would let four columns (about 960 px) pass a 900 px window.
    expect(classes).not.toContain("lg:max-w-6xl");
  });

  it("opens on the court in the address, and on the General Court for one the tree does not have", async () => {
    const view = openWithoutWallet("/1/courts/join?court=3");
    await pickerShown();
    expect(fieldText()).toContain("Token Listing");
    view.unmount();
    const unknown = openWithoutWallet("/1/courts/join?court=9");
    await pickerShown();
    expect(fieldText()).toContain("General Court");
    expect(urlOf(unknown.current())).toBe("/1/courts/join?court=9");
  });

  it("puts the court picked with Select in the address, replacing the entry, and reopens on its path", async () => {
    const view = openWithoutWallet("/1/courts/join");
    await pickerShown();
    const user = userEvent.setup();
    await user.click(field());
    await user.click(await screen.findByRole("row", { name: "Blockchain" }));
    await user.click(await screen.findByRole("row", { name: "Token Listing" }));
    await user.click(screen.getByRole("button", { name: /^Select\s+Token Listing$/ }));
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts/join", search: "?court=3", action: "REPLACE" });
    expect(view.seen).toHaveLength(2);
    await waitFor(() => expect(fieldText()).toContain("Token Listing"));
    await user.click(field());
    const listing = await screen.findByRole("row", { name: "Token Listing" });
    expect(listing.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("row", { name: "Blockchain" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("waits for a name that never answers until its bound and its retry, while the picked court's terms show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = policyUri("m2");
    mocks.loadPolicy.mockImplementation((_config, uri) =>
      uri === held
        ? new Promise<PolicyLoad>((resolve) =>
            setTimeout(() => {
              resolve({ policy: {}, problems: [], error: SENTINEL });
            }, 20_000),
          )
        : Promise.resolve(world.policies.get(uri) as PolicyLoad),
    );
    openWithoutWallet("/1/courts/join?court=3");
    await waitFor(() => expect(terms()?.textContent).toContain("36,000PNK"));
    expect(connects()).toHaveLength(1);
    // The picked court's own policy, already downloaded, shows while the sibling's is out.
    await waitFor(() => expect(page().getByText("Token rules.")).toBeTruthy());
    expect(page().getByRole("region", { name: "Court Policy" }).querySelectorAll(".animate-pulse")).toHaveLength(0);
    expect(page().queryByRole("button", { name: /Court$/ })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(page().queryByRole("button", { name: /Court$/ })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await pickerShown();
    expect(mocks.loadPolicy.mock.calls.filter(([, uri]) => uri === held).map(([, , options]) => options)).toEqual([
      undefined,
      { cache: "reload" },
    ]);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) }).click(field());
    expect(await screen.findByRole("row", { name: "Court #2" })).toBeTruthy();
  });

  it("keeps the shown picker, its popover open, when the tree read again names a policy that is still downloading", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openWithoutWallet("/1/courts/join?court=2");
    await pickerShown();
    const shown = field();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) }).click(shown);
    const row = await screen.findByRole("row", { name: "General Court" });
    // The open popover hides the page from the accessibility tree.
    const fieldBehind = () =>
      within(screen.getByRole("main", { hidden: true })).getByRole("button", { name: /Court$/, hidden: true });
    const changed = policyUri("n2");
    const court = world.chains[1]?.courts.get(2n);
    if (court !== undefined) world.chains[1]?.courts.set(2n, { ...court, uri: changed });
    const answers: ((load: PolicyLoad) => void)[] = [];
    mocks.loadPolicy.mockImplementation((_config, asked) =>
      asked === changed
        ? new Promise<PolicyLoad>((resolve) => answers.push(resolve))
        : Promise.resolve(world.policies.get(asked) as PolicyLoad),
    );
    // The tree is read again every 10 minutes while the page is visible.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    expect(fieldBehind()).toBe(shown);
    expect(fieldBehind().textContent).toContain("Court #2");
    expect(screen.getByRole("row", { name: "General Court" })).toBe(row);
    expect(screen.getByRole("row", { name: "Court #2" })).toBeTruthy();
    await act(async () => {
      for (const answer of answers) answer(loaded({ name: "Corte Nueva" }));
    });
    await waitFor(() => expect(fieldBehind().textContent).toContain("Corte Nueva"));
    expect(fieldBehind()).toBe(shown);
    expect(screen.getByRole("row", { name: "General Court" })).toBe(row);
  });
});

describe("Join a Court's terms", () => {
  it("shows a deep court's terms, truncated, with its path as Part of", async () => {
    openWithoutWallet("/1/courts/join?court=3");
    await waitFor(() => expect(terms()?.textContent).toContain("36,000PNK"));
    const text = terms()?.textContent ?? "";
    expect(text).toContain("Min Stake36,000PNK");
    // 36,000 x 5001 / 10000 = 18,003.6, shown whole.
    expect(text).toContain("Stake per vote18,003PNK");
    expect(text).toContain("VotesPublic");
    expect(text).toContain("Reward per coherent vote0.005ETH");
    await waitFor(() => expect(text.length).toBeGreaterThan(0));
    await waitFor(() => expect(terms()?.textContent).toContain("Part ofGeneral Court / Blockchain"));
    expect([...(terms()?.querySelectorAll("bdi") ?? [])].map((name) => name.textContent)).toEqual([
      "General Court",
      "Blockchain",
    ]);
    expect(screen.getByRole("button", { name: "About Public" }).getAttribute("aria-description")).toBe(
      "Jurors in this court cast their vote in a single step, visible to others.",
    );
  });

  it("shows no Part of for the General Court, Hidden votes with its help, and stPNK on Gnosis", async () => {
    const view = openWithoutWallet("/1/courts/join?court=2");
    await waitFor(() => expect(terms()?.textContent).toContain("VotesHidden"));
    expect(screen.getByRole("button", { name: "About Hidden" }).getAttribute("aria-description")).toBe(
      "Jurors in this court must commit their vote first and reveal it later.",
    );
    view.unmount();
    openWithoutWallet("/100/courts/join");
    await waitFor(() => expect(terms()?.textContent).toContain("Min Stake3,000stPNK"));
    expect(terms()?.textContent).not.toContain("Part of");
    expect(terms()?.textContent).toContain("xDAI");
  });

  it("shows the terms' failure with Retry and no Stake place when they fail, the policy still shown", async () => {
    mocks.readCourtParams.mockRejectedValueOnce(new Error(SENTINEL));
    openWithoutWallet("/1/courts/join?court=3");
    expect(await page().findByText("The court terms could not load.")).toBeTruthy();
    expect(connects()).toHaveLength(0);
    expect(await page().findByText("Token rules.")).toBeTruthy();
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(connects()).toHaveLength(1));
  });
});

describe("Join a Court's texts", () => {
  it("shows Required Skills when present and the policy's description then summary, with no court-name heading", async () => {
    openWithoutWallet("/1/courts/join?court=1");
    expect(await page().findByRole("region", { name: "Required Skills" })).toBeTruthy();
    const policy = await page().findByRole("region", { name: "Court Policy" });
    await waitFor(() => expect(policy.textContent).toContain("Blockchain cases."));
    await waitFor(() => expect(policy.textContent).toContain("Policies:"));
    expect((policy.textContent ?? "").indexOf("Blockchain cases.")).toBeLessThan(
      (policy.textContent ?? "").indexOf("Policies:"),
    );
    expect(page().queryByRole("heading", { name: "Blockchain" })).toBeNull();
  });

  it("shows Stake again at the end past 1,000 characters of text, once otherwise", async () => {
    const view = openWithoutWallet("/1/courts/join?court=1");
    await waitFor(() => expect(connects()).toHaveLength(2));
    // The second closes the card under a hairline, at the text's left edge.
    const footer = connects()[1]?.parentElement;
    expect(footer?.classList).toContain("xl:ml-16");
    expect(footer?.parentElement?.classList).toContain("border-t");
    view.unmount();
    openWithoutWallet("/1/courts/join?court=3");
    await waitFor(() => expect(page().getByText("Token rules.")).toBeTruthy());
    expect(connects()).toHaveLength(1);
  });

  // Required Skills, description and summary count together; 1,000 characters is still short.
  for (const [skills, description, places] of [
    [990, 10, 1],
    [990, 11, 2],
    [1_001, 0, 2],
  ] as const)
    it(`shows ${String(places)} Stake place(s) for ${String(skills)} characters of Required Skills and ${String(description)} of description`, async () => {
      world.policies.set(
        policyUri("m3"),
        loaded({
          name: "Token Listing",
          requiredSkills: "s".repeat(skills),
          ...(description === 0 ? {} : { description: "d".repeat(description) }),
        }),
      );
      openWithoutWallet("/1/courts/join?court=3");
      await waitFor(() => expect(page().getByRole("region", { name: "Required Skills" }).textContent).toContain("sss"));
      await waitFor(() => expect(connects()).toHaveLength(places));
      await settle();
      expect(connects()).toHaveLength(places);
    });

  it("shows no text section for a court with no policy text", async () => {
    openWithoutWallet("/1/courts/join?court=2");
    await waitFor(() => expect(terms()?.textContent).toContain("VotesHidden"));
    await settle();
    expect(page().queryByRole("region", { name: "Court Policy" })).toBeNull();
    expect(page().queryByRole("region", { name: "Required Skills" })).toBeNull();
  });

  it("names a policy that could not be downloaded Court #<id> in the field only, with its failure and Retry", async () => {
    const uri = policyUri("m3");
    const good = world.policies.get(uri) as PolicyLoad;
    world.policies.set(uri, { policy: {}, problems: [], error: SENTINEL });
    openWithoutWallet("/1/courts/join?court=3");
    await pickerShown();
    expect(fieldText()).toContain("Court #3");
    expect(terms()?.textContent).toContain("36,000PNK");
    expect(connects()).toHaveLength(1);
    expect(page().getByText("The court policy could not load.")).toBeTruthy();
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    const reads = mocks.readSubcourt.mock.calls.length;
    world.policies.set(uri, good);
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fieldText()).toContain("Token Listing"));
    expect(await page().findByText("Token rules.")).toBeTruthy();
    expect(mocks.readSubcourt.mock.calls).toHaveLength(reads);
  });

  it("names a broken policy file Invalid Court Data with no text section", async () => {
    world.policies.set(policyUri("m3"), {
      policy: "x",
      problems: [{ problem: "not an object" }],
    });
    openWithoutWallet("/1/courts/join?court=3");
    await pickerShown();
    expect(fieldText()).toContain("Invalid Court Data");
    expect(page().queryByRole("region", { name: "Court Policy" })).toBeNull();
  });

  it("opens a policy's link to the court's own pages in the app, and warns before one that leaves", async () => {
    const view = openWithoutWallet("/1/courts/join?court=3");
    const inApp = await page().findByRole("link", { name: "Courts" });
    const leaving = page().getByRole("link", { name: "the guide" });
    expect(leaving.hasAttribute("href")).toBe(false);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(leaving);
    const dialog = await screen.findByRole("dialog", { name: "You are leaving Kleros Court" });
    expect(dialog.textContent).toContain("https://guide.invalid/listing");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(inApp);
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts", action: "PUSH" });
  });

  it("returns to Courts on the page's chain from Back to Courts", async () => {
    openWithoutWallet("/100/courts/join");
    expect((await page().findByRole("link", { name: "Back to Courts" })).getAttribute("href")).toBe("/100/courts");
  });
});

describe("Join a Court's loading and failure", () => {
  it("shows only the tree's failure with Retry when the tree cannot be read", async () => {
    mocks.readSubcourt.mockRejectedValueOnce(new Error(SENTINEL));
    openWithoutWallet("/1/courts/join?court=3");
    expect(await page().findByText("The courts could not load.")).toBeTruthy();
    expect(terms()).toBeNull();
    expect(page().queryByRole("region")).toBeNull();
    expect(connects()).toHaveLength(0);
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await pickerShown();
  });

  /**
   * Holds the walk's read of one court's subcourts on a chain (by default Mainnet's last level, Token Listing under
   * Blockchain) until the test answers it; true fails it.
   */
  function holdLevel(chainId = 1, courtId = 3n) {
    let answer: (failed: boolean) => void = () => undefined;
    const held = new Promise<void>((resolve, reject) => {
      answer = (failed) => {
        if (failed) reject(new Error(SENTINEL));
        else resolve();
      };
    });
    // A rejection the walk has not reached yet is still handled.
    held.catch(() => undefined);
    const read = mocks.readSubcourt.getMockImplementation();
    mocks.readSubcourt.mockImplementation(async (config, chain, id) => {
      if (chain === chainId && id === courtId) await held;
      return (read as NonNullable<typeof read>)(config, chain, id);
    });
    return answer;
  }
  const lastLevelAsked = () => mocks.readSubcourt.mock.calls.filter(([, chainId, id]) => chainId === 1 && id === 3n);

  it("shows a court the walk has found, its terms and policy, before the walk's deeper levels, the field after", async () => {
    const answer = holdLevel();
    openWithoutWallet("/1/courts/join?court=1");
    await waitFor(() => expect(terms()?.textContent).toContain("Min Stake"));
    const policy = await page().findByRole("region", { name: "Court Policy" });
    await waitFor(() => expect(policy.textContent).toContain("Blockchain cases."));
    expect(lastLevelAsked()).toHaveLength(1);
    expect(page().queryByRole("button", { name: /Court$/ })).toBeNull();
    act(() => {
      answer(false);
    });
    await pickerShown();
    expect(fieldText()).toContain("Blockchain");
    await waitFor(() => expect(terms()?.textContent).toContain("Part ofGeneral Court"));
  });

  it("shows the General Court for a court the tree does not have only once the whole tree is read, no court before", async () => {
    const answer = holdLevel();
    openWithoutWallet("/1/courts/join?court=999");
    await waitFor(() => expect(lastLevelAsked()).toHaveLength(1));
    await settle();
    expect(terms()).toBeNull();
    expect(
      page().getByRole("region", { name: "Court Policy" }).querySelectorAll(".animate-pulse").length,
    ).toBeGreaterThan(0);
    expect(page().queryByText("Every case starts here.")).toBeNull();
    expect(page().queryByText("Blockchain cases.")).toBeNull();
    act(() => {
      answer(false);
    });
    await pickerShown();
    expect(fieldText()).toContain("General Court");
    await waitFor(() =>
      expect(page().getByRole("region", { name: "Court Policy" }).textContent).toContain("Every case starts here."),
    );
  });

  it("shows only the tree's failure with Retry when the walk fails after it found the picked court", async () => {
    const answer = holdLevel();
    openWithoutWallet("/1/courts/join?court=1");
    await waitFor(() => expect(terms()?.textContent).toContain("Min Stake"));
    act(() => {
      answer(true);
    });
    expect(await page().findByText("The courts could not load.")).toBeTruthy();
    expect(terms()).toBeNull();
    expect(page().queryByRole("region")).toBeNull();
    expect(connects()).toHaveLength(0);
    expect(page().getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows the new chain's courts as its walk finds them, never the old chain's, after a move to another chain during the walk", async () => {
    const answerMainnet = holdLevel();
    const answerGnosis = holdLevel(100, 1n);
    const view = openWithoutWallet("/1/courts/join?court=1");
    await waitFor(() => expect(terms()?.textContent).toContain("Min Stake"));
    act(() => {
      void view.navigate()("/100/courts/join");
    });
    expect(await page().findByText("Gnosis cases start here.")).toBeTruthy();
    expect(page().queryByText("Blockchain cases.")).toBeNull();
    expect(page().queryByText("Every case starts here.")).toBeNull();
    act(() => {
      answerMainnet(false);
    });
    await settle();
    expect(page().queryByText("Every case starts here.")).toBeNull();
    act(() => {
      answerGnosis(false);
    });
    await pickerShown();
    expect(fieldText()).toContain("Gnosis General");
    expect(page().getByText("Gnosis cases start here.")).toBeTruthy();
    expect(page().queryByText("Blockchain cases.")).toBeNull();
    expect(page().queryByText("Every case starts here.")).toBeNull();
  });

  it("keeps the picked court while the tree is read again, then shows its new policy address's text", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openWithoutWallet("/1/courts/join?court=1");
    await pickerShown();
    await waitFor(() => expect(page().getByText("Blockchain cases.")).toBeTruthy());
    const answer = holdLevel();
    const changed = policyUri("n1");
    world.policies.set(changed, loaded({ name: "Blockchain", description: "Blockchain cases, new rules." }));
    const court = world.chains[1]?.courts.get(1n);
    if (court !== undefined) world.chains[1]?.courts.set(1n, { ...court, uri: changed });
    const asked = lastLevelAsked().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    await waitFor(() => expect(lastLevelAsked()).toHaveLength(asked + 1));
    expect(terms()?.textContent).toContain("Min Stake");
    expect(page().getByText("Blockchain cases.")).toBeTruthy();
    act(() => {
      answer(false);
    });
    expect(await page().findByText("Blockchain cases, new rules.")).toBeTruthy();
    expect(page().queryByText("Blockchain cases.")).toBeNull();
  });

  it("downloads a policy that fails at most twice in one visit, its one automatic retry included, until Retry", async () => {
    const root = policyUri("m0");
    world.policies.set(root, { policy: {}, problems: [], error: SENTINEL });
    const modes = () =>
      mocks.loadPolicy.mock.calls.filter(([, uri]) => uri === root).map(([, , options]) => options?.cache ?? "default");
    const view = openWithoutWallet("/1/courts/join");
    await pickerShown();
    expect(fieldText()).toContain("Court #0");
    expect(await page().findByText("The court policy could not load.")).toBeTruthy();
    // Another court picked, then the General Court again: the same visit.
    for (const path of ["/1/courts/join?court=3", "/1/courts/join"]) {
      act(() => {
        void view.navigate()(path);
      });
      await settle();
    }
    expect(await page().findByText("The court policy could not load.")).toBeTruthy();
    await settle();
    expect(modes()).toEqual(["default", "reload"]);
    // A new visit gets its own automatic retry.
    for (const path of ["/1/courts", "/1/courts/join"]) {
      act(() => {
        void view.navigate()(path);
      });
      await settle();
    }
    expect(await page().findByText("The court policy could not load.")).toBeTruthy();
    await settle();
    expect(modes()).toEqual(["default", "reload", "default", "reload"]);
  });

  it("keeps the shown picker in place while Retry downloads a failed policy again, that court Court #<id> until it arrives", async () => {
    const uri = policyUri("m3");
    const good = world.policies.get(uri) as PolicyLoad;
    world.policies.set(uri, { policy: {}, problems: [], error: SENTINEL });
    openWithoutWallet("/1/courts/join?court=3");
    await pickerShown();
    const shown = field();
    expect(fieldText()).toContain("Court #3");
    const answers: ((load: PolicyLoad) => void)[] = [];
    mocks.loadPolicy.mockImplementation((_config, asked) =>
      asked === uri
        ? new Promise<PolicyLoad>((resolve) => answers.push(resolve))
        : Promise.resolve(world.policies.get(asked) as PolicyLoad),
    );
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await settle();
    expect(field()).toBe(shown);
    expect(fieldText()).toContain("Court #3");
    await act(async () => {
      answers[0]?.(good);
    });
    await waitFor(() => expect(fieldText()).toContain("Token Listing"));
    expect(field()).toBe(shown);
  });

  it("waits again for every name on another chain after the picker showed on the first", async () => {
    const view = openWithoutWallet("/1/courts/join");
    await pickerShown();
    const held = policyUri("g1");
    mocks.loadPolicy.mockImplementation((_config, asked) =>
      asked === held
        ? new Promise<PolicyLoad>(() => undefined)
        : Promise.resolve(world.policies.get(asked) as PolicyLoad),
    );
    act(() => {
      void view.navigate()("/100/courts/join");
    });
    expect(await page().findByText("Gnosis cases start here.")).toBeTruthy();
    await settle();
    expect(page().queryByRole("button", { name: /Court$/ })).toBeNull();
  });

  it("shows the terms and Stake while another court's policy is out, and the policy section's rows while its own is", async () => {
    const own = policyUri("m3");
    mocks.loadPolicy.mockImplementation((_config, uri) =>
      uri === own ? new Promise<PolicyLoad>(() => undefined) : Promise.resolve(world.policies.get(uri) as PolicyLoad),
    );
    openWithoutWallet("/1/courts/join?court=3");
    await waitFor(() => expect(terms()?.textContent).toContain("36,000PNK"));
    expect(connects()).toHaveLength(1);
    const policy = page().getByRole("region", { name: "Court Policy" });
    expect(policy.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
  });

  it("draws Stake in both places of a long text, each opening the window on the picked court; Back keeps the page", async () => {
    const scrolls = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const { view } = await openConnected("/1/courts/join?court=1");
    await waitFor(() => expect(page().getAllByRole("button", { name: "Stake" })).toHaveLength(2));
    const shown = terms();
    for (const index of [0, 1]) {
      fireEvent.click(page().getAllByRole("button", { name: "Stake" })[index] as HTMLElement);
      expect(await screen.findByRole("heading", { name: "Stake PNK in Blockchain" })).toBeTruthy();
      expect(core.readStaking).toHaveBeenLastCalledWith(expect.anything(), 1, TEST_ACCOUNT, 1n);
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(urlOf(view.current())).toBe("/1/courts/join?court=1");
      expect(fieldText()).toContain("Blockchain");
      expect(terms()).toBe(shown);
    }
    expect(scrolls).not.toHaveBeenCalled();
    expect(connects()).toHaveLength(0);
  });
});

const TOKENS_FAILED = "Your token balances could not load.";

describe("Join a Court's Stake on Gnosis", () => {
  beforeEach(() => {
    world.policies.set(policyUri("g1"), loaded({ name: "Gnosis Curation", summary: "x".repeat(1_100) }));
  });

  it("shows a failed balance read under the pressed place only and opens nothing", async () => {
    world.chains[100]?.tokens?.delete(TEST_ACCOUNT.toLowerCase());
    await openConnected("/100/courts/join?court=1", 100);
    await waitFor(() => expect(page().getAllByRole("button", { name: "Stake" })).toHaveLength(2));
    const [first, atEnd] = page().getAllByRole("button", { name: "Stake" }) as [HTMLElement, HTMLElement];
    await waitFor(() => expect(atEnd.querySelector(".invisible")).toBeNull());
    fireEvent.click(atEnd);
    await waitFor(() => expect(page().getAllByText(TOKENS_FAILED)).not.toHaveLength(0));
    const place = atEnd.parentElement as HTMLElement;
    expect(within(place).getAllByText(TOKENS_FAILED)).toHaveLength(page().getAllByText(TOKENS_FAILED).length);
    expect(within(first.parentElement as HTMLElement).queryByText(TOKENS_FAILED)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.readStaking).not.toHaveBeenCalled();
  });

  it("goes to Tokens with xPNK and no stPNK, never to the window or a send", async () => {
    world.chains[100]?.tokens?.set(TEST_ACCOUNT.toLowerCase(), { xPNK: amount("5"), stPNK: 0n });
    const { view } = await openConnected("/100/courts/join?court=1", 100);
    await waitFor(() => expect(page().getAllByRole("button", { name: "Stake" })).toHaveLength(2));
    const stake = page().getAllByRole("button", { name: "Stake" })[0] as HTMLElement;
    await waitFor(() => expect(stake.querySelector(".invisible")).toBeNull());
    fireEvent.click(stake);
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/100/tokens", action: "PUSH" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.sendStake).not.toHaveBeenCalled();
  });

  it("opens the window on the picked court with stPNK", async () => {
    await openConnected("/100/courts/join?court=1", 100);
    await waitFor(() => expect(page().getAllByRole("button", { name: "Stake" })).toHaveLength(2));
    const stake = page().getAllByRole("button", { name: "Stake" })[1] as HTMLElement;
    await waitFor(() => expect(stake.querySelector(".invisible")).toBeNull());
    fireEvent.click(stake);
    expect(await screen.findByRole("heading", { name: "Stake stPNK in Gnosis Curation" })).toBeTruthy();
    expect(core.readStaking).toHaveBeenCalledWith(expect.anything(), 100, TEST_ACCOUNT, 1n);
  });
});

describe("Join a Court under the switch dialog", () => {
  it("shows the page's chain's court, then the wallet chain's General Court after Close", async () => {
    world.chains[1]?.courts.set(1n, {
      children: [3n],
      uri: policyUri("m1"),
      params: params({ minStake: amount("1234") }),
    });
    world.policies.set(policyUri("g1"), loaded({ name: "Gnosis Curation", description: "Curation on Gnosis." }));
    const { view } = await openConnected("/1/courts/join?court=1", 100);
    expect(screen.getByRole("dialog")).toBeTruthy();
    const behind = () => within(screen.getByRole("main", { hidden: true }));
    await waitFor(() => expect(behind().getByText("Blockchain cases.")).toBeTruthy());
    expect(screen.getByRole("main", { hidden: true }).querySelector("dl")?.textContent).toContain("1,234PNK");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/100/courts/join");
    await pickerShown();
    expect(fieldText()).toContain("Gnosis General");
    expect(await page().findByText("Gnosis cases start here.")).toBeTruthy();
    expect(page().queryByText("Blockchain cases.")).toBeNull();
  });

  it("shows the new chain's policy, never the old chain's late answer, when both chains' courts name one file", async () => {
    // One address on both chains: the old chain's answer is kept out by the chain in the read's key and by the
    // cancelled read of the page that left; either alone suffices.
    const shared = policyUri("m0");
    const gnosis = world.chains[100]?.courts.get(0n);
    if (gnosis !== undefined) world.chains[100]?.courts.set(0n, { ...gnosis, uri: shared });
    const held: ((value: PolicyLoad) => void)[] = [];
    mocks.loadPolicy.mockImplementation((_config, uri) => {
      if (uri !== shared) return Promise.resolve(world.policies.get(uri) as PolicyLoad);
      if (held.length === 0) return new Promise<PolicyLoad>((resolve) => held.push(resolve));
      return Promise.resolve(loaded({ name: "Gnosis General", description: "Gnosis cases start here." }));
    });
    await openConnected("/1/courts/join", 100);
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(await page().findByText("Gnosis cases start here.")).toBeTruthy();
    await act(async () => {
      held[0]?.(loaded({ name: "General Court", description: "Mainnet text." }));
    });
    await settle();
    expect(page().queryByText("Mainnet text.")).toBeNull();
    expect(page().getByText("Gnosis cases start here.")).toBeTruthy();
    expect(fieldText()).toContain("Gnosis General");
  });

  it("keeps the page's chain's court after Switch, the wallet then on it", async () => {
    const { view } = await openConnected("/1/courts/join?court=1", 100);
    fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Ethereum Mainnet" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(urlOf(view.current())).toBe("/1/courts/join?court=1");
    expect(await page().findByText("Blockchain cases.")).toBeTruthy();
    await pickerShown();
    expect(fieldText()).toContain("Blockchain");
  });
});
