/**
 * The page is on the court's origin as tests name it (creatorLinks.ts PAGE_URL), served over https as the court is.
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://court.invalid/1/courts/join?court=3"}
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Root } from "hast";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_LINKS,
  LEAVING_LINKS,
  LISTED_HOSTS_OVER_HTTP,
  PAGE_ORIGIN,
  MIXED_ADDRESS_LINKS,
  MIXED_ADDRESS_TEXT,
  REFUSED_LINKS,
  REFUSED_PICTURES,
  TEST_KLEROS_ORIGINS,
} from "../test/creatorLinks.ts";
import {
  installMarkdownWorker,
  LATE_MS,
  markdownWorkers,
  nextMarkdownAnswer,
} from "../test/safe-content/markdownWorker.ts";
import { LeavingDialog } from "../pages/courts/LeavingDialog.tsx";
import { CreatorLink } from "./CreatorLink.tsx";
import { fileTypeAnswer } from "./fileTypeCheck.ts";
import { FORMAT_TIMEOUT_MS } from "./formatQueue.ts";
import { MAX_NESTING } from "./markdownParse.ts";
import { prepareTree, renderTree } from "./markdownRender.tsx";
import { TextLinksContext } from "./TextLink.tsx";
import { SafeMarkdown, type LeavingLinkProps } from "./index.ts";
import { MAX_FORMAT_LENGTH, PLAIN_AFTER_MS } from "./SafeMarkdown.tsx";

const leaving: LeavingLinkProps[] = [];

/** The page's link policy, standing in: it records each link it is given. */
function LeavingLink(props: LeavingLinkProps) {
  leaving.push(props);
  return (
    <span data-leaving={props.href} className={props.className}>
      {props.children}
    </span>
  );
}

/** The addresses of the links the page's link policy drew, in the page's order. */
const leavingShown = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-leaving]")].map((link) => link.getAttribute("data-leaving"));

const onNavigate = vi.fn<(to: string) => void>();
const onError = vi.fn();

function show(text: string) {
  return render(<SafeMarkdown text={text} onNavigate={onNavigate} LeavingLink={LeavingLink} onError={onError} />);
}

/** Shows `text` and waits until it is formatted (or plain, if formatting fails). */
async function formatted(text: string, timeout?: number) {
  const view = show(text);
  await waitFor(() => expect(view.container.querySelector("[aria-busy]")).toBeNull(), { timeout });
  return view;
}

const PAGE_PATH = "/1/courts/join?court=3";

beforeEach(() => {
  installMarkdownWorker();
  leaving.length = 0;
  onNavigate.mockReset();
  onError.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SafeMarkdown formatting", () => {
  it("formats CommonMark, headings two levels down and at the text's size", async () => {
    const { container } = await formatted(
      "# One\n\n## Two\n\n###### Six\n\nSome **bold** and *em*.\n\n- a\n- b\n\n> quote",
    );
    const headings = [...container.querySelectorAll("h1,h2,h3,h4,h5,h6")];
    expect(headings.map((h) => h.tagName)).toEqual(["H3", "H4", "H6"]);
    // 32 px above a first-level heading, 24 above a deeper one, 8 between a heading and what follows it, another
    // heading included.
    expect(headings.map((h) => h.className)).toEqual([
      "mt-8 font-semibold first:mt-0 [&+*]:mt-2",
      "mt-6 font-semibold first:mt-0 [&+*]:mt-2",
      "mt-6 font-semibold first:mt-0 [&+*]:mt-2",
    ]);
    expect(container.querySelector("p")?.className).toBe("mt-3 first:mt-0");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("em")?.textContent).toBe("em");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector("blockquote")?.textContent).toContain("quote");
  });

  it("formats an ordered list from its first number and a thematic break, each spaced as a block", async () => {
    const { container } = await formatted("Before.\n\n3. three\n4. four\n\n---\n\nAfter.");
    const list = container.querySelector("ol");
    expect(list?.getAttribute("start")).toBe("3");
    expect(list?.className).toBe("mt-3 first:mt-0 list-decimal pl-6");
    expect([...(list?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual(["three", "four"]);
    expect(container.querySelector("hr")?.className).toBe("mt-3 first:mt-0 border-klerosUIComponentsStroke");
  });

  it("shows raw HTML and comments as text, never as elements", async () => {
    const text =
      '<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\n<a href="javascript:alert(1)">x</a>\n\n<!-- note -->';
    const { container } = await formatted(text);
    expect(container.querySelector("script, img, a, iframe")).toBeNull();
    for (const part of [
      "<script>alert(1)</script>",
      'onerror="alert(1)"',
      '<a href="javascript:alert(1)">',
      "<!-- note -->",
    ])
      expect(container.textContent).toContain(part);
  });
});

describe("SafeMarkdown links", () => {
  // Markdown percent-encodes a space or tab in an address, which then reads as a path of the app: a page, not a scheme.
  for (const href of REFUSED_LINKS)
    it(`keeps a link to ${JSON.stringify(href)}, as a reference and as an autolink, as words`, async () => {
      const text = `[inline words](<${href}>) and [reference words][r] and <${href}>\n\n[r]: <${href}>`;
      const { container } = await formatted(text);
      expect(leaving).toEqual([]);
      expect(container.textContent).toContain("inline words");
      expect(container.textContent).toContain("reference words");
      for (const anchor of container.querySelectorAll("a"))
        expect(new URL(anchor.href).origin).toBe(window.location.origin);
      if (!/\s/.test(href)) expect(container.querySelector("a")).toBeNull();
      expect(onNavigate).not.toHaveBeenCalled();
    });

  it("judges an entity-encoded scheme as the browser reads it", async () => {
    const { container } = await formatted("[words](&#106;avascript:alert(1))");
    expect(container.querySelector("a")).toBeNull();
    expect(leaving).toEqual([]);
  });

  for (const href of LEAVING_LINKS)
    it(`hands a link to ${JSON.stringify(href)} to the page's link policy, with its words and the link look`, async () => {
      const { container } = await formatted(`[words](${href})`);
      expect(leavingShown(container)).toEqual([new URL(href, window.location.href).href]);
      expect(leaving[0]?.className).toContain("underline");
      expect(screen.getByText("words").closest("[data-leaving]")).not.toBeNull();
    });

  it("shows a link to the court's own origin in the app, in the same tab, through the router", async () => {
    const user = userEvent.setup();
    const { container } = await formatted(
      APP_LINKS.map(({ href }, index) => `[link ${String(index)}](${href})`).join(" "),
    );
    for (const [index, { to }] of APP_LINKS.entries()) {
      const link = screen.getByRole("link", { name: `link ${String(index)}` });
      expect(link.getAttribute("href")).toBe(to);
      expect(link.hasAttribute("target")).toBe(false);
      await user.click(link);
    }
    expect(onNavigate.mock.calls).toEqual(APP_LINKS.map(({ to }) => [to]));
    // The router moved nothing here: no document load, no address change.
    expect(`${window.location.pathname}${window.location.search}`).toBe(PAGE_PATH);
    expect(leavingShown(container)).toEqual([]);
  });

  it("leaves a press with a key for another tab, or with another button, to the browser", async () => {
    const user = userEvent.setup();
    await formatted("[courts](/1/courts)");
    // The browser's own action is stopped after the link's handler ran: jsdom does not open pages.
    const stop = (event: Event) => {
      event.preventDefault();
    };
    window.addEventListener("click", stop);
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("link", { name: "courts" }));
    await user.keyboard("{/Control}");
    for (const press of [{ shiftKey: true }, { metaKey: true }, { altKey: true }, { button: 1 }])
      fireEvent.click(screen.getByRole("link", { name: "courts" }), press);
    window.removeEventListener("click", stop);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("keeps the title a link is written with", async () => {
    await formatted('[out](https://site.invalid/page "Out title") and [in](/1/courts "In title")');
    expect(leaving[0]?.title).toBe("Out title");
    expect(screen.getByRole("link", { name: "in" }).getAttribute("title")).toBe("In title");
  });
});

describe("SafeMarkdown's address rule, at each of its two steps", () => {
  const PAGE = "https://court.invalid/1/courts/join?court=3";
  const element = (tagName: string, properties: Record<string, string>) => ({
    type: "element" as const,
    tagName,
    properties,
    children: [{ type: "text" as const, value: tagName }],
  });

  it("empties every refused address the formatter gives, before anything is drawn", () => {
    const tree: Root = {
      type: "root",
      children: [
        ...REFUSED_LINKS.map((href) => element("a", { href })),
        ...REFUSED_PICTURES.map((src) => element("img", { src })),
        element("a", { href: "https://site.invalid/page" }),
        element("a", { href: "/1/courts" }),
        element("img", { src: "https://files.invalid/a.png" }),
        element("blockquote", { cite: "https://site.invalid/source" }),
      ],
    };
    const prepared = prepareTree(tree, PAGE);
    expect(prepared.children.map((node) => (node.type === "element" ? node.properties : undefined))).toEqual([
      ...REFUSED_LINKS.map(() => ({ href: "" })),
      ...REFUSED_PICTURES.map(() => ({ src: "" })),
      { href: "https://site.invalid/page" },
      { href: "/1/courts" },
      { src: "https://files.invalid/a.png" },
      { cite: "" },
    ]);
  });

  it("draws no link and no picture for a refused address even in a tree that skipped that step", () => {
    const tree: Root = {
      type: "root",
      children: [
        ...REFUSED_LINKS.map((href) => element("a", { href })),
        ...REFUSED_PICTURES.map((src, index) => element("img", { src, alt: `picture ${String(index)};` })),
        element("a", { href: "https://site.invalid/page" }),
      ],
    };
    const { container } = render(
      <TextLinksContext.Provider value={{ onNavigate, LeavingLink }}>
        <div>{renderTree(tree)}</div>
      </TextLinksContext.Provider>,
    );
    expect(container.querySelector("a, img")).toBeNull();
    expect(container.textContent).toBe(
      `${"a".repeat(REFUSED_LINKS.length)}${REFUSED_PICTURES.map((_src, index) => `picture ${String(index)};`).join("")}a`,
    );
    expect(leavingShown(container)).toEqual(["https://site.invalid/page"]);
  });
});

describe("SafeMarkdown pictures", () => {
  it("loads an https picture with no referrer, lazily, at most the text's width", async () => {
    const { container } = await formatted("![a sign](https://files.invalid/a.png)");
    const picture = container.querySelector("img");
    expect(picture?.getAttribute("src")).toBe("https://files.invalid/a.png");
    expect(picture?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(picture?.getAttribute("loading")).toBe("lazy");
    expect(picture?.className).toContain("max-w-full");
    expect(picture?.getAttribute("alt")).toBe("a sign");
  });

  for (const src of REFUSED_PICTURES)
    it(`shows a picture at ${JSON.stringify(src)} as its alt text and requests nothing`, async () => {
      const { container } = await formatted(`![the alt text](<${src}>)`);
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toContain("the alt text");
    });

  it("treats a picture inside a link as that link", async () => {
    const { container } = await formatted("[![Yes](https://files.invalid/yes.png)](https://site.invalid/vote)");
    expect(leavingShown(container)).toEqual(["https://site.invalid/vote"]);
    expect(container.querySelector("[data-leaving] img")?.getAttribute("src")).toBe("https://files.invalid/yes.png");
  });
});

describe("SafeMarkdown off the page's main thread", () => {
  it("formats in the worker, one module worker from its own file, never on the page", async () => {
    await formatted("*worker*");
    const worker = markdownWorkers().at(-1);
    expect(worker?.options).toEqual({ type: "module" });
    expect(worker?.url).toMatch(/\/markdown\.worker\.ts(?:\?|$)/);
    expect(worker?.texts).toContain("*worker*");
  });

  for (const [name, text] of [
    ["64 KB of emphasis marks", "a*".repeat(32_768)],
    ["2,000 nested quotes", "> ".repeat(2000) + "deep"],
    ["10,000 nested quotes", ">".repeat(10_000) + " deep"],
  ] as const)
    // The double parses on the test's own thread: the emphasis text takes seconds there, as it does in the worker.
    it(`shows ${name} with no crash on the page`, { timeout: 30_000 }, async () => {
      const { container } = await formatted(text, 25_000);
      expect(onError).not.toHaveBeenCalled();
      expect(container.textContent?.length).toBeGreaterThan(0);
    });

  it("leaves text nested past the bound unformatted, its address still a link", async () => {
    const text = `${"> ".repeat(MAX_NESTING + 20)}deep [words](https://site.invalid/deep) https://site.invalid/bare`;
    const { container } = await formatted(text);
    expect(container.textContent).toContain("[words](https://site.invalid/deep)");
    expect(leavingShown(container)).toEqual(["https://site.invalid/deep", "https://site.invalid/bare"]);
  });
});

const PLAIN_TEXT = MIXED_ADDRESS_TEXT;

function expectPlainWithLinks(container: HTMLElement, text = PLAIN_TEXT) {
  expect(container.textContent).toBe(text);
  expect(leavingShown(container)).toEqual(MIXED_ADDRESS_LINKS);
  expect(container.querySelector("a")).toBeNull();
}

describe("SafeMarkdown plain text", () => {
  it("shows nothing for the first moment, then the text plain while the worker is slow, then formatted", async () => {
    vi.useFakeTimers();
    nextMarkdownAnswer("late");
    const { container } = show(PLAIN_TEXT);
    expect(container.querySelector("[aria-busy]")).not.toBeNull();
    expect(container.textContent).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAIN_AFTER_MS - 1);
    });
    expect(container.textContent).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expectPlainWithLinks(container);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LATE_MS - PLAIN_AFTER_MS);
    });
    expect(container.textContent).not.toContain("[the rules]");
    expect(screen.getByText("the rules").closest("[data-leaving]")?.getAttribute("data-leaving")).toBe(
      "https://site.invalid/rules",
    );
  });

  it("drops one view's formatted text at once when its text changes, and shows the new text plain after the wait", async () => {
    vi.useFakeTimers();
    const view = show("*court A policy*");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(view.container.querySelector("em")?.textContent).toBe("court A policy");
    nextMarkdownAnswer("never");
    view.rerender(
      <SafeMarkdown text={PLAIN_TEXT} onNavigate={onNavigate} LeavingLink={LeavingLink} onError={onError} />,
    );
    expect(view.container.textContent).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAIN_AFTER_MS);
    });
    expectPlainWithLinks(view.container);
  });

  it("stops a worker that never answers, keeps that text plain, and formats the next text in a new worker", async () => {
    vi.useFakeTimers();
    nextMarkdownAnswer("never");
    const first = show(PLAIN_TEXT);
    const stuck = markdownWorkers().at(-1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FORMAT_TIMEOUT_MS);
    });
    expect(stuck?.terminated).toBe(true);
    expectPlainWithLinks(first.container);
    const second = show("*next*");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(second.container.querySelector("em")?.textContent).toBe("next");
    expect(markdownWorkers().at(-1)).not.toBe(stuck);
  });

  it("shows a text longer than the formatting bound plain at once, without the worker", () => {
    const sent = markdownWorkers().flatMap((worker) => worker.texts).length;
    const text = `${PLAIN_TEXT}${" ".repeat(MAX_FORMAT_LENGTH)}`;
    const { container } = show(text);
    expectPlainWithLinks(container, text);
    expect(markdownWorkers().flatMap((worker) => worker.texts)).toHaveLength(sent);
  });

  // Each destination as a Markdown link: balanced parentheses and a closing underscore or dot belong to the address.
  const DESTINATIONS = [
    "https://site.invalid/policy.pdf",
    "https://site.invalid/rules(2021)_final.pdf",
    "https://site.invalid/terms_",
    "https://site.invalid/a(b)c.",
    "mailto:someone@site.invalid",
  ];

  it("links the same address in plain text as formatted for a Markdown link", async () => {
    const text = DESTINATIONS.map((href, index) => `[link ${String(index)}](${href})`).join(" and ");
    const formattedView = await formatted(text);
    const formattedLinks = leavingShown(formattedView.container);
    expect(formattedLinks).toEqual(DESTINATIONS);
    const plain = show(`${text}${" ".repeat(MAX_FORMAT_LENGTH)}`);
    expect(leavingShown(plain.container)).toEqual(formattedLinks);
    expect(plain.container.textContent).toBe(`${text}${" ".repeat(MAX_FORMAT_LENGTH)}`);
  });

  // An ampersand spelled as a character reference in each form the formatter reads one, and spellings it leaves as
  // written: no semicolon, a reference of a reference, too many digits.
  const AMPERSANDS = ["&amp;", "&AMP;", "&#38;", "&#x26;", "&#X26;", "&amp", "&amp;amp;", "&#00038;", "&#12345678;"];
  // Numeric references the formatter turns into U+FFFD: zero, a C1 control, a surrogate.
  const REPLACED = ["&#0;", "&#128;", "&#xD800;"];
  // Numeric references to white space, which the address parser would drop from a link but the formatter escapes.
  const SPACES = ["&#9;", "&#10;", "&#12;", "&#13;", "&#32;"];

  it("opens the ampersand's and numeric character references of a Markdown destination in plain text as the formatter decodes them, and an autolink's as written", async () => {
    const join = (reference: string) => `${PAGE_ORIGIN}/1/courts/join?view=policy${reference}court=3`;
    const atEnd = (reference: string) => `${PAGE_ORIGIN}/1/courts/join?court=3${reference}`;
    const addresses = [...AMPERSANDS, ...REPLACED, ...SPACES].map(join).concat(SPACES.map(atEnd));
    const text = addresses
      .map((address, index) => {
        const n = String(index);
        return `[inline ${n}](${address}) [angle ${n}](<${address}>) [defined ${n}] <${address}>\n\n[defined ${n}]: ${address}\n`;
      })
      .join("\n");
    const hrefs = (container: HTMLElement) =>
      [...container.querySelectorAll("a[href]")].map((link) => link.getAttribute("href"));
    const formattedView = await formatted(text);
    const formattedHrefs = hrefs(formattedView.container);
    formattedView.unmount();
    const plain = show(`${text}${" ".repeat(MAX_FORMAT_LENGTH)}`);
    // Plain text links the definition where the formatter links its use; each line has one of each.
    const order = (list: (string | null)[]) => [...list].sort();
    expect(order(hrefs(plain.container))).toEqual(order(formattedHrefs));
    expect(plain.container.textContent).toBe(`${text}${" ".repeat(MAX_FORMAT_LENGTH)}`);
    // The Join link selects court 3 in plain text too.
    const [inline] = screen.getAllByRole("link", { name: join("&amp;") });
    await userEvent.setup().click(inline as HTMLElement);
    expect(onNavigate.mock.calls.at(-1)).toEqual(["/1/courts/join?view=policy&court=3"]);
  });

  it("drops the punctuation that ends a sentence, and a closing parenthesis it did not open, after an address in running text", () => {
    const text = `See https://site.invalid/a. Or (https://site.invalid/b), or https://site.invalid/c_!${" ".repeat(MAX_FORMAT_LENGTH)}`;
    const { container } = show(text);
    expect(leavingShown(container)).toEqual([
      "https://site.invalid/a",
      "https://site.invalid/b",
      "https://site.invalid/c",
    ]);
    expect(container.textContent).toBe(text);
  });

  it("scans an address with a run of half a million dots in one pass", () => {
    const address = `https://site.invalid/${".".repeat(500_000)}a`;
    const text = `${address}${" ".repeat(MAX_FORMAT_LENGTH)}`;
    const { container } = show(text);
    expect(leavingShown(container)).toEqual([address]);
  });

  it("keeps every refused address as text in plain text too", () => {
    const text = `${REFUSED_LINKS.join(" ")}${" ".repeat(MAX_FORMAT_LENGTH)}`;
    const { container } = show(text);
    expect(container.textContent).toBe(text);
    expect(leavingShown(container)).toEqual([]);
    expect(container.querySelector("a")).toBeNull();
  });

  it("shows the text plain when formatting fails", async () => {
    nextMarkdownAnswer("failed");
    const { container } = await formatted(PLAIN_TEXT);
    expectPlainWithLinks(container);
    expect(onError).not.toHaveBeenCalled();
  });

  for (const [step, answer] of [
    ["preparing", "tree without properties"],
    ["drawing", "tree without children"],
  ] as const)
    it(`shows the text plain after a crash while ${step} it, reports once with no text, and formats the next text`, async () => {
      nextMarkdownAnswer(answer);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const view = await formatted(PLAIN_TEXT);
      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
      expectPlainWithLinks(view.container);
      // What is reported is React's own: the error and the component stack, no word or address of the text.
      const [error, errorInfo] = onError.mock.calls[0] as [unknown, Record<string, unknown>];
      expect(Object.keys(errorInfo).filter((key) => errorInfo[key] !== undefined)).toEqual(["componentStack"]);
      for (const part of ["the rules", "site.invalid", "javascript:"]) {
        expect(String(errorInfo.componentStack)).not.toContain(part);
        expect(String(error)).not.toContain(part);
      }
      view.rerender(
        <SafeMarkdown text="*after*" onNavigate={onNavigate} LeavingLink={LeavingLink} onError={onError} />,
      );
      await waitFor(() => expect(view.container.querySelector("em")?.textContent).toBe("after"));
      expect(onError).toHaveBeenCalledTimes(1);
    });

  it("never shows a result for a text no longer shown", async () => {
    const view = show("*old*");
    view.rerender(<SafeMarkdown text="*new*" onNavigate={onNavigate} LeavingLink={LeavingLink} onError={onError} />);
    await waitFor(() => expect(view.container.querySelector("em")?.textContent).toBe("new"));
    expect(view.container.textContent).not.toContain("old");
  });
});

describe("SafeMarkdown addresses written as plain words", () => {
  /** What the page's link policy is handed for `text` once it is formatted. */
  const handedFor = async (text: string) => {
    const view = await formatted(text);
    const handed = leaving.splice(0);
    view.unmount();
    return handed;
  };

  // Addresses that must warn though they look like, or hold, a Kleros host; a reversing control; an encoded scheme.
  const LOOK_ALIKES = [
    "https://app.kleros.invalid.site.invalid/x",
    "https://app-kleros.invalid/x",
    "https://app.kleros.invalid@site.invalid/x",
    "https://someone@app.kleros.invalid/x",
    "https://app.kleros.invalid:8443/x",
    "https://app.kleros.invalid./x",
    "https://аpp.kleros.invalid/x",
    new URL("https://аpp.kleros.invalid/x").href,
    ...LISTED_HOSTS_OVER_HTTP,
    "https://site.invalid/\u202Efdp.exe",
    "&#104;ttps://site.invalid/x",
  ];

  for (const address of [...LEAVING_LINKS.filter((href) => !href.startsWith("//")), ...LOOK_ALIKES])
    it(`hands ${JSON.stringify(address)} written as plain words to the page's link policy as the written link`, async () => {
      const bare = await handedFor(`See ${address} now`);
      const written = await handedFor(`See [${address}](${address}) now`);
      expect(bare).toEqual(written);
      expect(bare.map((link) => link.href)).toEqual([new URL(address.replace("&#104;", "h")).href]);
    });

  // Every refused address with no white space in it, and schemes spelled with character references or a control.
  const REFUSED_BARE = [
    ...REFUSED_LINKS.filter((href) => !/\s/.test(href)),
    "&#106;avascript:alert(1)",
    "&#x6A;avascript:alert(1)",
    "java&#115;cript:alert(1)",
    "javascript&colon;alert(1)",
    "data&colon;text/html,x",
    "\u202Ejavascript:alert(1)",
  ];

  for (const address of REFUSED_BARE)
    it(`keeps ${JSON.stringify(address)} written as plain words as text`, async () => {
      const { container } = await formatted(`See ${address} now`);
      expect(container.querySelector("a")).toBeNull();
      expect(leaving).toEqual([]);
      expect(onNavigate).not.toHaveBeenCalled();
    });

  it("shows an address on the court's own origin in the app, through the router", async () => {
    const user = userEvent.setup();
    const { container } = await formatted(`Back to ${PAGE_ORIGIN}/1/courts now`);
    await user.click(screen.getByRole("link", { name: `${PAGE_ORIGIN}/1/courts` }));
    expect(onNavigate.mock.calls).toEqual([["/1/courts"]]);
    expect(leavingShown(container)).toEqual([]);
  });

  it("links the same addresses formatted as unformatted", async () => {
    const { container } = await formatted(MIXED_ADDRESS_TEXT);
    expect(container.textContent).not.toContain("[the rules]");
    expect(leavingShown(container)).toEqual(MIXED_ADDRESS_LINKS);
  });

  it("leaves addresses in code, in a link's words, inside an HTML tag or block and in a refused scheme as text", async () => {
    const { container } = await formatted(
      [
        "`https://site.invalid/a`",
        "    https://site.invalid/b",
        "```\nhttps://site.invalid/c\n```",
        "[https://site.invalid/d](https://site.invalid/e) [https://site.invalid/f][r] [https://site.invalid/g]",
        '<span title="https://site.invalid/h">https://site.invalid/i</span>',
        "<div>\nhttps://site.invalid/j\n</div>",
        "javascript:alert(1) blob:https://site.invalid/k",
        "[r]: https://site.invalid/l\n[https://site.invalid/g]: https://site.invalid/m",
      ].join("\n\n"),
    );
    expect(leavingShown(container)).toEqual([
      "https://site.invalid/e",
      "https://site.invalid/l",
      "https://site.invalid/m",
      "https://site.invalid/i",
    ]);
    expect(container.querySelector("a")).toBeNull();
  });

  it("links an address made past the nesting bound in the unformatted text", async () => {
    const { container } = await formatted(`${"> ".repeat(MAX_NESTING - 1)}see https://site.invalid/edge`);
    expect(container.textContent).toContain("see https://site.invalid/edge");
    expect(leavingShown(container)).toEqual(["https://site.invalid/edge"]);
  });

  describe("under the court's link policy", () => {
    let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
    beforeEach(() => {
      fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("no network")));
      vi.stubGlobal("fetch", fetch);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    const PolicyLink = (props: LeavingLinkProps) => (
      <CreatorLink {...props} origins={TEST_KLEROS_ORIGINS} Warning={LeavingDialog} />
    );
    const policyFormatted = async (text: string) => {
      const view = render(
        <SafeMarkdown text={text} onNavigate={onNavigate} LeavingLink={PolicyLink} onError={onError} />,
      );
      await waitFor(() => expect(view.container.querySelector("[aria-busy]")).toBeNull());
      return view;
    };
    const dialog = () => screen.getByRole("dialog", { name: "You are leaving Kleros Court" });
    /** The link named `name` inside the formatted text: the unformatted text draws no paragraph or list item. */
    const formattedLink = (name: string) => {
      const link = screen.getByRole("link", { name });
      expect(link.closest("p, li")).not.toBeNull();
      return link;
    };

    for (const address of ["https://site.invalid/page", ...LOOK_ALIKES])
      it(`warns before ${JSON.stringify(address)} written as plain words, with no browser address`, async () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const user = userEvent.setup();
        await policyFormatted(`Read ${address}.`);
        const words = address.replace("&#104;", "h");
        const link = formattedLink(words);
        expect(link.hasAttribute("href")).toBe(false);
        await user.click(link);
        expect(dialog().textContent).toContain(new URL(words).href);
        expect(open).not.toHaveBeenCalled();
      });

    it("opens a Kleros site written as plain words, before a sentence's dot and a line break, directly in a new tab", async () => {
      await policyFormatted(
        "Voted upon by holders at https://app.kleros.invalid. \nSee the lists at https://app.kleros.invalid/lists",
      );
      for (const words of ["https://app.kleros.invalid", "https://app.kleros.invalid/lists"]) {
        const link = formattedLink(words);
        expect(link.getAttribute("href")).toBe(new URL(words).href);
        expect(link.getAttribute("target")).toBe("_blank");
        expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      }
    });

    /** A file server that answers `type` for every HEAD. */
    const serverAnswers = (type: string) => {
      fetch.mockImplementation(() => Promise.resolve(new Response(null, { headers: { "content-type": type } })));
    };

    it("opens a file-server address written alone on a list item's line once the server says it is no page", async () => {
      serverAnswers("image/png");
      const file = "https://files.kleros.invalid/ipfs/QmBarePicture/a.png";
      await policyFormatted(`- IPFS link to image. \n${file}`);
      await waitFor(() => expect(formattedLink(file).getAttribute("href")).toBe(file));
      expect(fetch.mock.calls.map(([address, init]) => [address, init?.method])).toEqual([[file, "HEAD"]]);
    });

    it("warns before a file-server address written as plain words that the server serves as a page", async () => {
      serverAnswers("text/html; charset=utf-8");
      const user = userEvent.setup();
      const file = "https://files.kleros.invalid/ipfs/QmBarePage/index.html";
      await policyFormatted(`- IPFS link to image. \n${file}`);
      await waitFor(() => expect(fileTypeAnswer(file)).toBe("page"));
      await act(async () => {
        await Promise.resolve();
      });
      const link = formattedLink(file);
      expect(link.hasAttribute("href")).toBe(false);
      await user.click(link);
      expect(within(dialog()).getByText(/This file opens as a web page\./)).toBeTruthy();
      expect(dialog().textContent).toContain(file);
    });
  });
});
