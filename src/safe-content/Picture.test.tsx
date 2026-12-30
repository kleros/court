/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://court.invalid/1/courts/join?court=3"}
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IPFS_GATEWAY } from "../core/index.ts";
import { LeavingDialog } from "../ui/LeavingDialog/LeavingDialog.tsx";
import { REFUSED_PICTURES, TEST_KLEROS_ORIGINS } from "../test/creatorLinks.ts";
import {
  comesNear,
  installIntersectionObserver,
  staysAway,
  watchedOptions,
} from "../test/safe-content/intersectionObserver.ts";
import { installMarkdownWorker } from "../test/safe-content/markdownWorker.ts";
import { recordOpened } from "../test/safe-content/openedAddresses.ts";
import { jpeg, png, textFile } from "../test/safe-content/pictureFiles.ts";
import { CreatorLink, SafeMarkdown, type LeavingLinkProps } from "./index.ts";

const ORIGINS = { sites: TEST_KLEROS_ORIGINS.sites, fileServers: [DEFAULT_IPFS_GATEWAY] };
const PolicyLink = (props: LeavingLinkProps) => <CreatorLink {...props} origins={ORIGINS} Warning={LeavingDialog} />;

const onNavigate = vi.fn<(to: string) => void>();
let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
let opened: ReturnType<typeof recordOpened>;

beforeEach(() => {
  installMarkdownWorker();
  installIntersectionObserver();
  onNavigate.mockReset();
  fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", fetch);
  opened = recordOpened();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The file server: each GET answers `file`, each HEAD its `type`. */
function serverHolds(file: Uint8Array<ArrayBuffer>, type = "image/png") {
  fetch.mockImplementation((_address, init) =>
    Promise.resolve(new Response(init?.method === "HEAD" ? null : file, { headers: { "content-type": type } })),
  );
}

const requests = (method: "GET" | "HEAD") =>
  fetch.mock.calls.filter(([, init]) => (init?.method ?? "GET") === method).map(([address]) => address);

/** The text formatted, before anything in it is near the viewport. */
async function formatted(...texts: readonly string[]) {
  const view = render(
    <>
      {texts.map((text) => (
        <SafeMarkdown key={text} text={text} onNavigate={onNavigate} LeavingLink={PolicyLink} onError={vi.fn()} />
      ))}
    </>,
  );
  // The unformatted text, which shows when the worker is slow, draws no paragraph.
  await waitFor(() => expect(view.container.querySelectorAll("p")).toHaveLength(texts.length));
  return view;
}

/** The text formatted, with its pictures near the viewport and checked. */
async function shown(...texts: readonly string[]) {
  const view = await formatted(...texts);
  await comesNear();
  await waitFor(() => expect(view.container.querySelector("span:empty")).toBeNull());
  await settle();
  return view;
}

/** Lets a check and a file type answer reach the page. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

let fileCount = 0;
/** A file address no other test asks about: the answer about a file's type is kept for the document. */
const freshFile = (name = "a.png") => {
  fileCount += 1;
  return `${DEFAULT_IPFS_GATEWAY}/ipfs/b${"a".repeat(49 + fileCount)}/${name}`;
};
const ipfsForm = (url: string) => url.replace(`${DEFAULT_IPFS_GATEWAY}/ipfs/`, "ipfs://");
const inline = (type: string, file: Uint8Array) => `data:image/${type};base64,${Buffer.from(file).toString("base64")}`;

const pictures = (container: HTMLElement) => [...container.querySelectorAll("img")];
const sources = (container: HTMLElement) => pictures(container).map((picture) => picture.getAttribute("src"));
const dialogs = () => screen.queryAllByRole("dialog");
const dialog = () => screen.getByRole("dialog", { name: "You are leaving Kleros Court" });

describe("a picture on the file server", () => {
  it("is drawn from its own address once its bytes pass, never before", async () => {
    const file = freshFile();
    let answer!: (response: Response) => void;
    fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { container } = await formatted(`![a sign](${ipfsForm(file)} "The sign")`);
    await comesNear();
    expect(requests("GET")).toEqual([file]);
    expect(pictures(container)).toEqual([]);
    await act(async () => {
      answer(new Response(png(640, 480)));
      await Promise.resolve();
    });
    await settle();
    expect(sources(container)).toEqual([file]);
    expect(pictures(container)[0]?.getAttribute("alt")).toBe("a sign");
    expect(pictures(container)[0]?.getAttribute("title")).toBe("The sign");
    expect(container.textContent).toBe("");
  });

  it("is asked for only once it is within 200 px of the viewport", async () => {
    serverHolds(png(640, 480));
    const { container } = await formatted(`![x](${ipfsForm(freshFile())})`);
    expect(watchedOptions()).toEqual([{ rootMargin: "200px" }]);
    await staysAway();
    expect(fetch).not.toHaveBeenCalled();
    await comesNear();
    await settle();
    expect(pictures(container)).toHaveLength(1);
  });

  it("is checked the same way when the text names it by reference or on another host", async () => {
    serverHolds(png(8193, 1));
    const [first, second] = [freshFile(), freshFile()];
    const elsewhere = second.replace(DEFAULT_IPFS_GATEWAY, "https://site.invalid");
    const { container } = await shown(`![x][r] ![y](${elsewhere})\n\n[r]: ${ipfsForm(first)}`);
    expect(requests("GET")).toEqual([first, second]);
    expect(container.textContent).toBe(
      "Image could not be shown. Open the file Image could not be shown. Open the file",
    );
  });

  it("has its referrer policy before its address, because a browser may ask for the file as the address is set", async () => {
    serverHolds(png(640, 480));
    const { container } = await shown(`![x](${ipfsForm(freshFile())})`);
    const [picture] = pictures(container);
    expect(picture?.getAttribute("referrerpolicy")).toBe("no-referrer");
    const names = picture?.getAttributeNames() ?? [];
    expect(names.indexOf("referrerpolicy")).toBeLessThan(names.indexOf("src"));
  });

  it("is at most as wide as the text and 8192 px high, and shrinks whole", async () => {
    serverHolds(png(640, 8192));
    const { container } = await shown(`![x](${ipfsForm(freshFile())}) ![y](${inline("png", png(64, 64))})`);
    expect(pictures(container)).toHaveLength(2);
    for (const picture of pictures(container)) {
      expect(picture.style.maxHeight).toBe("8192px");
      expect(picture.className.split(" ")).toEqual(expect.arrayContaining(["h-auto", "max-w-full", "object-contain"]));
    }
  });

  it.each([
    ["does not pass the check", () => serverHolds(png(8193, 1))],
    ["cannot be downloaded", () => undefined],
  ])("shows a notice with a link to the file when it %s", async (_name, answer) => {
    answer();
    const { container } = await shown(`Before ![x](${ipfsForm(freshFile())}) after`);
    expect(pictures(container)).toEqual([]);
    expect(container.textContent).toBe("Before Image could not be shown. Open the file after");
  });

  it("ends its download when its text leaves the page, also when it came near more than once", async () => {
    fetch.mockImplementation(
      (_address, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    const { unmount } = await formatted(`![x](${ipfsForm(freshFile())})`);
    await comesNear();
    await comesNear();
    const signal = fetch.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("shows the same notice when the browser cannot draw it", async () => {
    serverHolds(png(640, 480));
    const { container } = await shown(`![x](${ipfsForm(freshFile())})`);
    fireEvent.error(pictures(container)[0] as HTMLElement);
    await settle();
    expect(pictures(container)).toEqual([]);
    expect(container.textContent).toBe("Image could not be shown. Open the file");
  });
});

describe("the same picture in two places", () => {
  it("is downloaded once for the check, and stays in one place when the other is gone", async () => {
    serverHolds(png(640, 480));
    const file = freshFile();
    const [first, second] = [`one ![x](${ipfsForm(file)})`, `two ![y](${file})`];
    const props = { onNavigate, LeavingLink: PolicyLink, onError: vi.fn() };
    const { container, rerender } = await shown(first, second);
    expect(requests("GET")).toEqual([file]);
    expect(sources(container)).toEqual([file, file]);
    rerender(<>{[<SafeMarkdown key={second} text={second} {...props} />]}</>);
    await settle();
    expect(sources(container)).toEqual([file]);
    expect(requests("GET")).toEqual([file]);
  });

  it("has a notice and a warning of its own in each place", async () => {
    serverHolds(textFile("<!doctype html>"), "text/html");
    const file = ipfsForm(freshFile());
    await shown(`![x](${file}) ![y](${file})`);
    expect(requests("GET")).toHaveLength(1);
    const links = screen.getAllByRole("link", { name: "Open the file" });
    expect(links).toHaveLength(2);
    fireEvent.click(links[1] as HTMLElement);
    expect(dialogs()).toHaveLength(1);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(dialogs()).toEqual([]);
  });

  it("is drawn in one place when the browser fails to draw it in the other", async () => {
    serverHolds(png(640, 480));
    const file = ipfsForm(freshFile());
    const { container } = await shown(`![x](${file}) ![y](${file})`);
    fireEvent.error(pictures(container)[0] as HTMLElement);
    expect(pictures(container)).toHaveLength(1);
  });
});

describe("a picture written in the text itself", () => {
  it("is drawn when its bytes pass, with no request", async () => {
    const src = inline("jpeg", jpeg(64, 64));
    const { container } = await formatted(`![x](${src})`);
    expect(sources(container)).toEqual([src]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is decoded once however often the text names it, and stays in the other places when one cannot draw it", async () => {
    const decode = vi.spyOn(globalThis, "atob");
    const { container } = await formatted(`${"![x][r] ".repeat(50)}\n\n[r]: ${inline("png", png(64, 64))}`);
    expect(pictures(container)).toHaveLength(50);
    expect(decode).toHaveBeenCalledTimes(1);
    fireEvent.error(pictures(container)[0] as HTMLElement);
    expect(pictures(container)).toHaveLength(49);
  });

  it("is drawn when React draws the text twice, as StrictMode does", async () => {
    const text = `![x](${inline("png", png(64, 64))})`;
    const { container } = render(
      <StrictMode>
        <SafeMarkdown text={text} onNavigate={onNavigate} LeavingLink={PolicyLink} onError={vi.fn()} />
      </StrictMode>,
    );
    await waitFor(() => expect(container.querySelector("p")).not.toBeNull());
    expect(pictures(container)).toHaveLength(1);
  });

  it("shows a notice when the browser cannot draw it", async () => {
    const { container } = await formatted(`![x](${inline("png", png(64, 64))})`);
    fireEvent.error(pictures(container)[0] as HTMLElement);
    expect(container.textContent).toBe("Image could not be shown.");
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("a picture that is never shown", () => {
  const NEVER = [
    ...REFUSED_PICTURES,
    inline("png", png(8193, 1)),
    inline("png", textFile("<p>x</p>")),
    "https://name@site.invalid/a.png",
    "https://name:word@site.invalid/a.png",
    "ipfs://short/a.png",
  ];

  it("is a notice with no link and no request", async () => {
    const { container } = await formatted(...NEVER.map((src) => `![x](<${src}>)`));
    const shownFor = [...container.querySelectorAll("p")].map(({ textContent }, n) => [NEVER[n], textContent]);
    expect(shownFor).toEqual(NEVER.map((src) => [src, "Image not shown"]));
    expect(container.querySelector("img, a, [role=link]")).toBeNull();
    expect(watchedOptions()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a picture on another website", () => {
  it("is a link that names the website, with no request before or on the press, and the warning before it opens", async () => {
    const user = userEvent.setup();
    const { container } = await formatted("![x](https://pictures.site.invalid:8443/a.png?b=1)");
    expect(container.textContent).toBe("Image from pictures.site.invalid:8443");
    expect(watchedOptions()).toEqual([]);
    await user.click(screen.getByRole("link", { name: "Image from pictures.site.invalid:8443" }));
    expect(dialog().textContent).toContain("https://pictures.site.invalid:8443/a.png?b=1");
    expect(opened).toEqual([]);
    await user.click(within(dialog()).getByRole("button", { name: "Continue" }));
    expect(opened).toEqual([["https://pictures.site.invalid:8443/a.png?b=1", "_blank", "noopener noreferrer"]]);
    expect(container.querySelector("img")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the link of a picture that is not shown", () => {
  it("asks for the picture icon, on a picture of another website and on a refused file, and no other link does", async () => {
    const icons = vi.fn<(icon: string | undefined, words: string) => void>();
    const LeavingLink = ({ icon, children, href }: LeavingLinkProps) => {
      icons(icon, href);
      return <span>{children}</span>;
    };
    const file = freshFile();
    render(
      <SafeMarkdown
        text={`![x](https://site.invalid/a.png) ![x](${ipfsForm(file)}) [y](https://site.invalid/rules)`}
        onNavigate={onNavigate}
        LeavingLink={LeavingLink}
        onError={vi.fn()}
      />,
    );
    await screen.findByText("y");
    await comesNear();
    await settle();
    expect(new Map(icons.mock.calls.map(([icon, href]) => [href, icon]))).toEqual(
      new Map([
        ["https://site.invalid/a.png", "image"],
        ["https://site.invalid/rules", undefined],
        [file, "image"],
      ]),
    );
  });
});

describe("the link to a file that is not shown", () => {
  const PAGE = /^This file opens as a web page\./;
  const UNCHECKED = /^We could not check what kind of file this is\./;
  const link = () => screen.getByRole("link", { name: "Open the file" });
  const presses = {
    "a press": () => fireEvent.click(link()),
    "a Ctrl press": () => fireEvent.click(link(), { ctrlKey: true }),
    "a Cmd press": () => fireEvent.click(link(), { metaKey: true }),
    Enter: async () => {
      link().focus();
      await userEvent.setup().keyboard("{Enter}");
    },
  };

  it.each([
    ...Object.entries(presses).map(
      ([name, press]) => [name, "a page named as a picture", press, "text/html; charset=utf-8", PAGE] as const,
    ),
    ["a press", "a file of unknown type", presses["a press"], "", UNCHECKED] as const,
  ])("warns on %s for %s, and opens nothing before Continue", async (_name, _file, press, type, reason) => {
    serverHolds(textFile("<!doctype html>"), type);
    const file = freshFile();
    await shown(`![x](${ipfsForm(file)})`);
    expect(requests("HEAD")).toEqual([file]);
    expect(link().hasAttribute("href")).toBe(false);
    await press();
    expect(within(dialog()).getByText(reason)).toBeTruthy();
    expect(dialog().textContent).toContain(file);
    expect(opened).toEqual([]);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Continue" }));
    expect(opened).toEqual([[file, "_blank", "noopener noreferrer"]]);
  });

  it("opens a file the server names as a picture directly, in a new tab with no referrer", async () => {
    serverHolds(png(8193, 1));
    const file = freshFile();
    await shown(`![x](${ipfsForm(file)})`);
    expect(link().getAttribute("href")).toBe(file);
    expect(link().getAttribute("target")).toBe("_blank");
    expect(link().getAttribute("rel")).toBe("noopener noreferrer");
  });
});

describe("a picture's link inside a link of the text", () => {
  const PICTURE = "https://pictures.site.invalid/a.png";
  const inside = (href: string, picture = PICTURE) => formatted(`[before ![x](${picture}) after](${href})`);
  const pictureLink = () => screen.getByRole("link", { name: /^Image from / });
  const middlePress = () => new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });

  it.each([
    ["a press", () => fireEvent.click(pictureLink())],
    [
      "Enter",
      async () => {
        pictureLink().focus();
        await userEvent.setup().keyboard("{Enter}");
      },
    ],
  ])("shows its own warning only, on %s and on every press in it", async (_name, press) => {
    await inside("https://site.invalid/vote");
    await press();
    expect(dialogs()).toHaveLength(1);
    expect(dialog().textContent).toContain(PICTURE);
    fireEvent.click(within(dialog()).getByText("pictures.site.invalid"));
    expect(dialogs()).toHaveLength(1);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(dialogs()).toEqual([]);
    await press();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Continue" }));
    expect(dialogs()).toEqual([]);
    expect(opened).toEqual([[PICTURE, "_blank", "noopener noreferrer"]]);
  });

  it("does not follow a link that opens directly, or one to a page of the app", async () => {
    for (const href of ["https://app.kleros.invalid/cases/1", "/1/courts"]) {
      const view = await inside(href);
      // False: the browser's own action, which would open the outer link, is off.
      expect(fireEvent(pictureLink(), middlePress())).toBe(false);
      expect(dialogs()).toEqual([]);
      expect(fireEvent.click(pictureLink())).toBe(false);
      expect(dialogs()).toHaveLength(1);
      expect(onNavigate).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("lets a file that opens directly open, and the outer link stays shut", async () => {
    serverHolds(png(8193, 1));
    await inside("https://site.invalid/vote", ipfsForm(freshFile()));
    await comesNear();
    await settle();
    const file = screen.getByRole("link", { name: "Open the file" });
    expect(file.hasAttribute("href")).toBe(true);
    expect(fireEvent.click(file)).toBe(true);
    // True: the browser's own action, a new tab at the file, stays on.
    expect(fireEvent(file, middlePress())).toBe(true);
    expect(dialogs()).toEqual([]);
  });

  it("leaves the words around it, and the notice's own words, to the outer link", async () => {
    await inside("https://site.invalid/vote", ipfsForm(freshFile()));
    await comesNear();
    await settle();
    fireEvent.click(screen.getByText(/Image could not be shown\./));
    expect(dialog().textContent).toContain("https://site.invalid/vote");
  });

  it("is the outer link when the picture is drawn", async () => {
    await inside("https://site.invalid/vote", inline("png", png(64, 64)));
    fireEvent.click(screen.getByRole("img", { name: "x" }));
    expect(dialog().textContent).toContain("https://site.invalid/vote");
  });
});

describe("a text whose pictures are links", () => {
  /** The text formatted, and everything in it near the viewport. */
  async function linked(text: string) {
    const view = render(
      <SafeMarkdown text={text} picturesAsLinks onNavigate={onNavigate} LeavingLink={PolicyLink} onError={vi.fn()} />,
    );
    await waitFor(() => expect(view.container.querySelector("p")).toBeTruthy());
    await comesNear();
    await settle();
    return view;
  }

  it("draws none and asks for no picture: each is the link of a picture that is not shown, or its words", async () => {
    serverHolds(png(64, 64));
    const file = freshFile();
    const { container } = await linked(
      `One ![x](https://pictures.site.invalid/a.png) two ![x](${ipfsForm(file)} "t") three ![x](${inline("png", png(64, 64))}) four ![x](javascript:alert(1))`,
    );
    expect(container.textContent).toBe(
      "One Image from pictures.site.invalid two Open the file three Image not shown four Image not shown",
    );
    expect(container.querySelector("img, picture, video, object, embed, [style], [src]")).toBeNull();
    expect(watchedOptions()).toEqual([]);
    // The file server is asked for the type of a file it is a link to, as for every link, never for the file.
    expect(fetch.mock.calls.map(([address, init]) => [address, init?.method])).toEqual([[file, "HEAD"]]);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Image from pictures.site.invalid",
      "Open the file",
    ]);
  });
});
