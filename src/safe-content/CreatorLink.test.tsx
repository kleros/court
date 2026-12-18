/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://court.invalid/1/courts/join?court=3"}
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { LEAVING_LINKS, TEST_KLEROS_ORIGINS } from "../test/creatorLinks.ts";
import { nextFrame } from "../test/shell/framedRoutes.tsx";
import { LeavingDialog } from "../pages/courts/LeavingDialog.tsx";
import { CreatorLink } from "./CreatorLink.tsx";
import { fileTypeAnswer } from "./fileTypeCheck.ts";
import { linkTarget } from "./linkTarget.ts";

const LINK_CLASS = "text-klerosUIComponentsPrimaryBlue underline";

let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
let open: MockInstance<typeof window.open>;

beforeEach(() => {
  fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", fetch);
  // With noopener the browser returns null, so null is no sign of a blocked tab.
  open = vi.spyOn(window, "open").mockReturnValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A link as SafeMarkdown hands it over: the address linkTarget parsed. */
function show(written: string, children: React.ReactNode = "the link") {
  const target = linkTarget(written, window.location.href);
  if (target.kind !== "leave") throw new Error(`${written} does not leave the court.`);
  return render(
    <p>
      <CreatorLink href={target.href} className={LINK_CLASS} origins={TEST_KLEROS_ORIGINS} Warning={LeavingDialog}>
        {children}
      </CreatorLink>
    </p>,
  );
}

const link = () => screen.getByRole("link");
const dialog = () => screen.getByRole("dialog", { name: "You are leaving Kleros Court" });

/** A file server that answers `type` for every HEAD. */
function serverAnswers(type: string) {
  fetch.mockImplementation(() => Promise.resolve(new Response(null, { headers: { "content-type": type } })));
}

/** A file address no other test asks about: each address's answer is kept for the document. */
let fileCount = 0;
const freshFile = (name = "terms.pdf") => {
  fileCount += 1;
  return `https://files.kleros.invalid/ipfs/Qm${String(fileCount)}/${name}`;
};

describe("a link to a Kleros site", () => {
  it("is a browser link that opens in a new tab with no opener and no referrer, and no warning", () => {
    show("https://app.kleros.invalid/cases/1");
    expect(link().getAttribute("href")).toBe("https://app.kleros.invalid/cases/1");
    expect(link().getAttribute("target")).toBe("_blank");
    expect(link().getAttribute("rel")).toBe("noopener noreferrer");
    expect(link().className).toBe(LINK_CLASS);
    fireEvent.click(link());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a link that warns first", () => {
  it.each(LEAVING_LINKS)("%s has no browser address, so nothing opens it before the warning", (written) => {
    show(written);
    expect(link().hasAttribute("href")).toBe(false);
    expect(link().className).toContain(LINK_CLASS);
    fireEvent(link(), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    fireEvent.contextMenu(link());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("shows the warning with the whole address on a press, a Ctrl or Cmd press, or Enter", async () => {
    const user = userEvent.setup();
    const address = "https://site.invalid/page";
    for (const press of [
      () => user.click(link()),
      () => fireEvent.click(link(), { ctrlKey: true }),
      () => fireEvent.click(link(), { metaKey: true }),
      async () => {
        link().focus();
        await user.keyboard("{Enter}");
      },
    ]) {
      const view = show(address);
      await press();
      expect(dialog().textContent).toContain(address);
      expect(open).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it.each([
    [
      "https://site.invalid/page",
      "This link opens a site that Kleros does not run. Check the address before you continue.",
    ],
    ["mailto:someone@site.invalid", "This link opens your email app to write to this address."],
    ["tel:+10000000000", "This link opens your phone app to call this number."],
  ])("%s says why it warns", (written, reason) => {
    show(written);
    fireEvent.click(link());
    expect(within(dialog()).getByText(reason)).toBeTruthy();
  });

  it("holds the focus on Cancel when it opens, opens nothing on Cancel, and gives the focus back to the link", async () => {
    const user = userEvent.setup();
    show("https://site.invalid/page");
    link().focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Cancel" }));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await nextFrame();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(link());
  });

  it.each([
    // The warning holds the focus on Cancel, where Escape is pressed.
    ["Escape", () => fireEvent.keyDown(within(dialog()).getByRole("button", { name: "Cancel" }), { key: "Escape" })],
    [
      "a press outside",
      () => {
        const outside = dialog().parentElement?.parentElement as Element;
        fireEvent.pointerDown(outside);
        fireEvent.mouseDown(outside);
        fireEvent.pointerUp(outside);
        fireEvent.mouseUp(outside);
        fireEvent.click(outside);
      },
    ],
  ])("opens nothing on %s", async (_name, close) => {
    show("https://site.invalid/page");
    fireEvent.click(link());
    act(close);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(open).not.toHaveBeenCalled();
  });

  it("opens a web address in exactly one new tab with no opener and no referrer on Continue, in the press", () => {
    show("https://site.invalid/page?a=1#b");
    fireEvent.click(link());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Continue" }));
    expect(open.mock.calls).toEqual([["https://site.invalid/page?a=1#b", "_blank", "noopener,noreferrer"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["mailto:someone@site.invalid", "tel:+10000000000"])(
    "hands %s to the browser in the press on Continue, with no new tab",
    (written) => {
      show(written);
      fireEvent.click(link());
      fireEvent.click(within(dialog()).getByRole("button", { name: "Continue" }));
      expect(open.mock.calls).toEqual([[written, "_self"]]);
    },
  );

  it("shows a 2,000-character address whole, and direction marks and zero-width characters encoded", () => {
    const long = `https://site.invalid/${"a".repeat(2_000)}`;
    const view = show(long);
    fireEvent.click(link());
    expect(dialog().textContent).toContain(long);
    view.unmount();
    show("https://site.invalid/\u202Eexe.pdf\u200B");
    fireEvent.click(link());
    const text = dialog().textContent ?? "";
    expect(text).toContain("https://site.invalid/%E2%80%AEexe.pdf%E2%80%8B");
    expect(text).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200B-\u200F]/);
    expect(within(dialog()).getByText("site.invalid").tagName).toBe("B");
  });

  it("closes with nothing opened when the link's address changes under the open warning", () => {
    const view = show("mailto:someone@site.invalid");
    fireEvent.click(link());
    expect(within(dialog()).getByText("This link opens your email app to write to this address.")).toBeTruthy();
    view.rerender(
      <p>
        <CreatorLink
          href="https://app.kleros.invalid/cases/1"
          className={LINK_CLASS}
          origins={TEST_KLEROS_ORIGINS}
          Warning={LeavingDialog}
        >
          the link
        </CreatorLink>
      </p>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(link().getAttribute("href")).toBe("https://app.kleros.invalid/cases/1");
    expect(open).not.toHaveBeenCalled();
  });

  it("is the link a picture is wrapped in: the picture's press warns with the link's address", () => {
    show("https://site.invalid/yes", <img src="https://pictures.invalid/yes.png" alt="Yes" />);
    fireEvent.click(screen.getByRole("img", { name: "Yes" }));
    expect(dialog().textContent).toContain("https://site.invalid/yes");
  });
});

describe("a link to a Kleros file server", () => {
  const UNCHECKED =
    "We could not check what kind of file this is. Anyone can upload files to this address, so it may not come from Kleros.";
  const PAGE =
    "This file opens as a web page. Anyone can upload files to this address, so it may not come from Kleros.";

  /** Lets the file server's answer reach the link. */
  const answered = () =>
    act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

  it("asks the server for the file's type when it is drawn and warns, as unchecked, before the answer", () => {
    fetch.mockImplementation(() => new Promise(() => undefined));
    const file = freshFile();
    show(file);
    expect(fetch.mock.calls.map(([address, init]) => [address, init?.method])).toEqual([[file, "HEAD"]]);
    expect(link().hasAttribute("href")).toBe(false);
    fireEvent.click(link());
    expect(within(dialog()).getByText(UNCHECKED)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  for (const server of TEST_KLEROS_ORIGINS.fileServers) {
    it(`on ${server}, becomes a browser link to that exact file, opened in a new tab, once the server says it is no page`, async () => {
      serverAnswers("application/pdf");
      const file = `${server}/ipfs/Qm${String((fileCount += 1))}/terms.pdf?page=2#top`;
      show(file);
      await answered();
      expect(fetch.mock.calls[0]?.[0]).toBe(file.replace("#top", ""));
      expect(link().getAttribute("href")).toBe(file);
      expect(link().getAttribute("target")).toBe("_blank");
      expect(link().getAttribute("rel")).toBe("noopener noreferrer");
      expect(link().className).toBe(LINK_CLASS);
      // Not cancelled: the browser opens the address itself.
      expect(fireEvent.click(link())).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each([
      ["a page type", () => serverAnswers("text/html; charset=utf-8"), PAGE],
      ["a picture that runs script", () => serverAnswers("image/svg+xml"), PAGE],
      ["no answer", () => fetch.mockImplementation(() => Promise.reject(new Error("refused"))), UNCHECKED],
      [
        "an error status",
        () =>
          fetch.mockImplementation(() =>
            Promise.resolve(new Response(null, { status: 404, headers: { "content-type": "application/pdf" } })),
          ),
        UNCHECKED,
      ],
      [
        "a redirect",
        () =>
          fetch.mockImplementation(() => {
            const response = new Response(null, { headers: { "content-type": "application/pdf" } });
            Object.defineProperty(response, "redirected", { value: true });
            return Promise.resolve(response);
          }),
        UNCHECKED,
      ],
      ["no type", () => fetch.mockImplementation(() => Promise.resolve(new Response(null))), UNCHECKED],
    ])(
      `on ${server}, warns once the server answered with %s, and opens nothing before Continue`,
      async (_name, answer, reason) => {
        answer();
        show(`${server}/ipfs/Qm${String((fileCount += 1))}/terms`);
        await answered();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(link().hasAttribute("href")).toBe(false);
        fireEvent.click(link());
        expect(within(dialog()).getByText(reason)).toBeTruthy();
        expect(open).not.toHaveBeenCalled();
      },
    );
  }

  it("keeps the focus on a file link when the server's answer makes it a browser link", async () => {
    let answer!: (response: Response) => void;
    fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    show(freshFile());
    link().focus();
    const focused = document.activeElement;
    await act(async () => {
      answer(new Response(null, { headers: { "content-type": "application/pdf" } }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(link().hasAttribute("href")).toBe(true);
    expect(document.activeElement).toBe(link());
    expect(link()).toBe(focused);
  });

  it("gives the focus back to the link on Cancel when the server's answer arrived under the open warning", async () => {
    const user = userEvent.setup();
    let answer!: (response: Response) => void;
    fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    show(freshFile());
    link().focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Cancel" }));
    await act(async () => {
      answer(new Response(null, { headers: { "content-type": "application/pdf" } }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await nextFrame();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(link().hasAttribute("href")).toBe(true);
    expect(document.activeElement).toBe(link());
  });

  it("asks again for the same file with a query, and uses only the new address's answer after a change", async () => {
    serverAnswers("application/pdf");
    const file = freshFile();
    const view = show(file);
    await answered();
    let answer!: (response: Response) => void;
    fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const renamed = `${file}?filename=terms.html`;
    view.rerender(
      <p>
        <CreatorLink href={renamed} className={LINK_CLASS} origins={TEST_KLEROS_ORIGINS} Warning={LeavingDialog}>
          the link
        </CreatorLink>
      </p>,
    );
    expect(fetch.mock.calls.at(-1)?.[0]).toBe(renamed);
    expect(link().hasAttribute("href")).toBe(false);
    fireEvent.click(link());
    expect(open).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain(renamed);
    await act(async () => {
      answer(new Response(null, { headers: { "content-type": "text/html" } }));
      await Promise.resolve();
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    fireEvent.click(link());
    expect(within(dialog()).getByText(PAGE)).toBeTruthy();
  });

  it("keeps an answer that arrives after the address changed for the address it was asked for", async () => {
    const pending: ((response: Response) => void)[] = [];
    fetch.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const first = freshFile();
    const view = show(first);
    const second = freshFile();
    const showSecond = () => {
      view.rerender(
        <p>
          <CreatorLink href={second} className={LINK_CLASS} origins={TEST_KLEROS_ORIGINS} Warning={LeavingDialog}>
            the link
          </CreatorLink>
        </p>,
      );
    };
    showSecond();
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([first, second]);
    await act(async () => {
      pending[0]?.(new Response(null, { headers: { "content-type": "application/pdf" } }));
      await Promise.resolve();
      await Promise.resolve();
    });
    // The first address keeps its own answer, though a later request had started.
    expect(fileTypeAnswer(first)).toBe("file");
    // Drawn again, the link reads the kept answers: the first address's answer is not the second's.
    showSecond();
    expect(link().hasAttribute("href")).toBe(false);
    fireEvent.click(link());
    expect(within(dialog()).getByText(UNCHECKED)).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await act(async () => {
      pending[1]?.(new Response(null, { headers: { "content-type": "text/html" } }));
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(link());
    expect(within(dialog()).getByText(PAGE)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    // Drawn for the first address again, the link uses that address's own answer: a browser link.
    view.rerender(
      <p>
        <CreatorLink href={first} className={LINK_CLASS} origins={TEST_KLEROS_ORIGINS} Warning={LeavingDialog}>
          the link
        </CreatorLink>
      </p>,
    );
    expect(link().getAttribute("href")).toBe(first);
  });
});

describe("a link's title", () => {
  it("is kept on a link that opens directly and on one that warns first", () => {
    const view = render(
      <CreatorLink
        href="https://app.kleros.invalid/cases/1"
        title="The case"
        className={LINK_CLASS}
        origins={TEST_KLEROS_ORIGINS}
        Warning={LeavingDialog}
      >
        direct
      </CreatorLink>,
    );
    expect(screen.getByRole("link", { name: "direct" }).getAttribute("title")).toBe("The case");
    view.unmount();
    render(
      <CreatorLink
        href="https://site.invalid/page"
        title="A page"
        className={LINK_CLASS}
        origins={TEST_KLEROS_ORIGINS}
        Warning={LeavingDialog}
      >
        warned
      </CreatorLink>,
    );
    expect(screen.getByRole("link", { name: "warned" }).getAttribute("title")).toBe("A page");
  });
});
